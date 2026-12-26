use crate::solver::{Position, Solver};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const RANKS: [&str; 13] = [
    "A", "2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K",
];
const TAGS: [i32; 13] = [-1, 1, 1, 1, 1, 1, 0, 0, 0, -1, -1, -1, -1];
const SHAPE: [f64; 13] = [
    -0.61, 0.38, 0.44, 0.55, 0.69, 0.46, 0.28, -0.02, -0.18, -0.51, -0.51, -0.51, -0.51,
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Read {
    counts: BTreeMap<String, u16>,
    settings: Value,
    cards: Vec<String>,
    dealer: Vec<String>,
    seated: bool,
    play_anyway: bool,
    limit: u16,
}

/// Convert all observed seats into the pooled shoe, Hi-Lo count, edge estimate and table action.
pub fn score(solver: &mut Solver, input: Read) -> Result<Value, String> {
    let cfg = input.settings;
    let decks = cfg["decks"].as_u64().unwrap_or(0);
    if !(1..=8).contains(&decks)
        || !(1..=12).contains(&input.limit)
        || input.counts.keys().any(|r| !RANKS.contains(&r.as_str()))
    {
        return Err("Invalid decks, count or limit".into());
    }
    let full = decks as u16 * 4;
    let mut shoe = [0u16; 10];
    let mut dealt = 0u16;
    let mut rc = 0;
    let mean = SHAPE.iter().sum::<f64>() / 13.;
    let centered = SHAPE.map(|v| v - mean);
    let avg = |tag| {
        (0..13)
            .filter(|&i| TAGS[i] == tag)
            .map(|i| centered[i].abs())
            .sum::<f64>()
            / 5.
    };
    let scale = 0.005 / ((avg(1) + avg(-1)) / 2.);
    let mut sum = 0.;
    for (i, rank) in RANKS.iter().enumerate() {
        let count = input.counts.get(*rank).copied().unwrap_or(0);
        if count > full {
            return Err("Impossible shoe count".into());
        }
        shoe[i.min(9)] += full - count;
        rc += count as i32 * TAGS[i];
        sum += count as f64 * (centered[i] * scale);
        dealt += count;
    }
    let left = full * 13 - dealt;
    if left < 13 {
        return Err("Too few cards left".into());
    }
    let tc = rc as f64 / (left as f64 / 52.);
    let edge = -0.007075 + (52. / left as f64) * sum;
    let before_cut = cfg["cut"]
        .as_u64()
        .unwrap_or(0)
        .saturating_sub(dealt as u64);
    let percent = edge * 100.;
    let (action, why) = if input.seated {
        if edge < 0. {
            (
                "LEAVE",
                format!("edge {percent:.2}% is below leave threshold"),
            )
        } else {
            ("STAY", format!("edge {percent:.2}% still positive"))
        }
    } else if before_cut < 25 {
        (
            "OUT",
            format!("only ~{before_cut} cards before the cut card"),
        )
    } else if edge >= 0.005 {
        ("SIT", format!("edge {percent:.2}% — take a seat"))
    } else {
        ("OUT", format!("edge {percent:.2}% below sit threshold"))
    };
    let suggested = if input.play_anyway || (edge > 0. && matches!(action, "SIT" | "STAY")) {
        (edge / 0.0025).round().clamp(1., 12.) as u16
    } else {
        0
    };
    let mut stats = json!({"action":action,"why":why,"rc":rc,"tc":tc,"edge":edge,"dealt":dealt,
        "suggested":suggested,"units":suggested.min(input.limit)});
    if input.dealer.len() != 1 || input.cards.len() < 2 {
        return Ok(stats);
    }
    let up = &input.dealer[0];
    let peek = cfg["peek"] == "both" || (cfg["peek"] == "ace" && up == "A");
    let pos = Position {
        player: input.cards,
        dealer_up: up.clone(),
        shoe,
        splits_taken: 0,
        rules: json!({"hitSoft17":cfg["hitSoft17"],"dealerPeeks":peek,"doubleAfterSplit":cfg["doubleAfterSplit"],
        "lateSurrender":cfg["lateSurrender"],"maxSplits":cfg["maxSplits"].as_u64().unwrap_or(1),
        "allowDoubleDown":cfg["doubleRule"] != "none", "doubleDownRestriction":cfg["doubleRule"],
        "blackjackPays":if cfg["payout"] == "6:5" {1.2} else {1.5}, "european":cfg["peek"]=="european",
        "allowResplitAces":cfg["resplitAces"], "allowDrawAfterSplitAces":cfg["drawAces"], "dependentSplits":cfg["dependentSplits"]}),
    };
    let result = solver.evaluate(&pos)?;
    stats["total"] = result["total"].clone();
    stats["dealerBust"] = result["dealerBust"].clone();
    let best = &result["best"];
    let name = best.as_str().ok_or("No selected action")?;
    let ev = &result["ev"];
    let value = ev[name].as_f64().ok_or("Unknown action")?;
    let second = ev
        .as_object()
        .ok_or("Invalid EV")?
        .iter()
        .filter(|(k, _)| *k != name)
        .filter_map(|(_, v)| v.as_f64())
        .reduce(f64::max)
        .unwrap_or(value);
    stats["play"] = if result["total"].as_u64().unwrap_or(0) > 21 {
        json!({"action":"bust","ev":{},"margin":0,"thinking":false,"isBlackjack":false})
    } else {
        json!({"action":best,"ev":ev,"margin":value-second,"thinking":false,"isBlackjack":result["isBlackjack"], "payout":cfg["payout"],
            "splitModel": if ev["split"].is_null() {""} else if cfg["dependentSplits"] == true {"Dependent split"} else {"Approximate split"}})
    };
    Ok(stats)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub session: Value,
    pub visible: Vec<String>,
    pub hands: BTreeMap<String, Vec<String>>,
    pub stats: Value,
}

/// Choose the next calibrated button only when turn timing, wager state and the visible hand agree.
pub fn next(input: Snapshot) -> Option<String> {
    let has = |k: &str| input.visible.iter().any(|v| v == k);
    let s = &input.session;
    let cfg = &s["cfg"];
    let phase = s["phase"].as_str()?;
    let mode = cfg["mode"].as_str()?;
    let placed = s["placed"].as_u64()?;
    if !matches!(mode, "semi" | "full" | "play" | "bet")
        || has("queued")
        || has("shuffle")
        || phase == "end"
    {
        return None;
    }
    if has("open") {
        if mode == "play" || phase == "deal" || has("hit") || has("stand") {
            return None;
        }
        let goal = s["goal"]
            .as_u64()
            .or_else(|| input.stats["units"].as_u64())?;
        if goal == 0 || goal > cfg["limit"].as_u64()? || placed > goal {
            return None;
        }
        if placed == 0
            && (input.stats["dealt"].as_u64()? >= cfg["cut"].as_u64()?
                || s["roundsBet"].as_u64()? >= cfg["rounds"].as_u64()?
                || s["committed"].as_u64()?.checked_add(goal.checked_mul(2)?)?
                    > cfg["budget"].as_u64()?)
        {
            return None;
        }
        if !has(&format!("sum{placed}"))
            || input
                .visible
                .iter()
                .filter(|v| v.starts_with("sum"))
                .count()
                != 1
        {
            return None;
        }
        let key = if placed == goal {
            if cfg["confirm"] != true {
                return None;
            }
            "confirm"
        } else if cfg["spot"] == true {
            if has("selected") {
                if has("chip") {
                    return None;
                }
                "spot"
            } else {
                if phase == "select" {
                    return None;
                }
                "chip"
            }
        } else {
            "chip"
        };
        return has(key).then(|| key.into());
    }
    if mode == "bet"
        || !matches!(phase, "hit" | "deal")
        || placed == 0
        || s["shoe"]["clearing"] == true
        || input.hands.get("dealer")?.len() != 1
        || input.stats["total"].as_u64()? >= 21
    {
        return None;
    }
    let length = input.hands.get("player")?.len();
    if length != s["hit"].as_u64().map_or(2, |n| n as usize + 1) {
        return None;
    }
    if cfg["seat"] == true && !(has("seat") || cfg["early"] == true && has("early")) {
        return None;
    }
    let key = input.stats["play"]["action"].as_str()?;
    (matches!(key, "hit" | "stand" | "split" | "double" | "surrender")
        && has("hit")
        && has("stand")
        && has(key))
    .then(|| key.to_owned())
}
