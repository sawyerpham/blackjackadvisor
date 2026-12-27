use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub player: Vec<String>,
    pub dealer_up: String,
    pub shoe: [u16; 10],
    pub rules: Value,
    #[serde(default)]
    pub splits_taken: u8,
}

type Distribution = [f64; 7];
const MIX: u64 = 0x9e3779b97f4a7c15;
const NONE: usize = 10;

pub struct Solver {
    dealer: Vec<(u64, Distribution)>,
    hands: Vec<(u64, f64)>,
    shoe: [u16; 10],
    up: usize,
    exclude: usize,
    h17: bool,
    das: bool,
    resplit_aces: bool,
    draw_aces: bool,
    restriction: String,
}

impl Default for Solver {
    fn default() -> Self {
        Self {
            dealer: vec![(0, [0.; 7]); 65536],
            hands: vec![(0, 0.); 4096],
            shoe: [0; 10],
            up: 0,
            exclude: NONE,
            h17: false,
            das: false,
            resplit_aces: false,
            draw_aces: false,
            restriction: String::new(),
        }
    }
}

pub fn index(rank: &str) -> Result<usize, String> {
    match rank {
        "A" => Ok(0),
        "10" | "T" | "J" | "Q" | "K" => Ok(9),
        "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" => Ok((rank.as_bytes()[0] - b'1') as usize),
        _ => Err("Invalid rank".into()),
    }
}

#[derive(Clone, Copy)]
struct Hand {
    low: usize,
    ace: bool,
}

impl Hand {
    fn add(self, i: usize) -> Self {
        Self {
            low: self.low + i + 1,
            ace: self.ace || i == 0,
        }
    }
    fn total(self) -> usize {
        self.low + if self.ace && self.low <= 11 { 10 } else { 0 }
    }
    fn key(self, removed: u64, excluded: usize) -> u64 {
        removed
            | (self.low as u64) << 51
            | (self.ace as u64) << 56
            | ((excluded != NONE) as u64) << 57
    }
}

fn draw(i: usize) -> u64 {
    1 << if i == 0 { 0 } else { 5 * i + 1 }
}

impl Solver {
    fn distribution(&mut self, h: Hand, left: u16, removed: u64, excluded: usize) -> Distribution {
        let key = h.key(removed, excluded);
        let slot = (key.wrapping_mul(MIX) >> 48) as usize;
        if self.dealer[slot].0 == key {
            return self.dealer[slot].1;
        }
        let mut out = [0.; 7];
        let available = left - self.shoe.get(excluded).copied().unwrap_or(0);
        for i in 0..10 {
            let n = self.shoe[i];
            if i == excluded || n == 0 {
                continue;
            }
            let p = n as f64 / available as f64;
            let next = h.add(i);
            let total = next.total();
            if total >= 17 && !(total == 17 && next.low == 7 && self.h17) {
                let finish = if total > 21 {
                    5
                } else if total == 21 && h.low == self.up + 1 {
                    6
                } else {
                    total - 17
                };
                out[finish] += p;
            } else {
                self.shoe[i] -= 1;
                let child = self.distribution(next, left - 1, removed + draw(i), NONE);
                self.shoe[i] += 1;
                for j in 0..7 {
                    out[j] += p * child[j];
                }
            }
        }
        self.dealer[slot] = (key, out);
        out
    }

    fn outcomes(&mut self, left: u16, removed: u64, excluded: usize) -> Distribution {
        self.distribution(
            Hand {
                low: self.up + 1,
                ace: self.up == 0,
            },
            left,
            removed,
            excluded,
        )
    }

    fn stand(&mut self, h: Hand, left: u16, removed: u64, excluded: usize) -> f64 {
        let total = h.total();
        if total > 21 {
            return -1.;
        }
        let d = self.outcomes(left, removed, excluded);
        let (mut win, mut lose) = (0., 0.);
        for (i, p) in d[..5].iter().enumerate() {
            if total > 17 + i {
                win += p;
            } else if total < 17 + i {
                lose += p;
            }
        }
        win + d[5] - (lose + d[6])
    }

    fn play(&mut self, h: Hand, left: u16, removed: u64, excluded: usize) -> f64 {
        if h.low > 21 {
            return -1.;
        }
        let key = h.key(removed, excluded);
        let slot = (key.wrapping_mul(MIX) >> 52) as usize;
        if self.hands[slot].0 == key {
            return self.hands[slot].1;
        }
        let best = self
            .stand(h, left, removed, excluded)
            .max(self.hit(h, left, removed, excluded, false));
        self.hands[slot] = (key, best);
        best
    }

    fn hit(&mut self, h: Hand, left: u16, removed: u64, excluded: usize, once: bool) -> f64 {
        let mut ev = 0.;
        for i in 0..10 {
            let n = self.shoe[i];
            if n == 0 {
                continue;
            }
            self.shoe[i] -= 1;
            let next = h.add(i);
            let key = removed + draw(i);
            let value = if once {
                self.stand(next, left - 1, key, excluded)
            } else {
                self.play(next, left - 1, key, excluded)
            };
            self.shoe[i] += 1;
            ev += n as f64 / left as f64 * value;
        }
        if once {
            2. * ev
        } else {
            ev
        }
    }

    fn can_double(&self, hand: Hand) -> bool {
        let total = hand.total();
        let soft = total != hand.low;
        match self.restriction.as_str() {
            "any" => true,
            "hard9to11" => !soft && (9..=11).contains(&total),
            "hard10or11" => !soft && (10..=11).contains(&total),
            "hard9to11AndSoft" => soft || (9..=11).contains(&total),
            _ => false,
        }
    }

    fn pair(&mut self, rank: usize, left: u16, removed: u64, resplits: u8) -> f64 {
        let mut ev = 0.;
        for i in 0..10 {
            let n = self.shoe[i];
            if n == 0 {
                continue;
            }
            let hand = Hand {
                low: rank + i + 2,
                ace: rank == 0 || i == 0,
            };
            self.shoe[i] -= 1;
            let key = removed + draw(i);
            let value = if i == rank && resplits > 0 && (rank != 0 || self.resplit_aces) {
                self.pair(rank, left - 1, key, resplits - 1)
            } else if rank == 0 && !self.draw_aces {
                self.stand(hand, left - 1, key, self.exclude)
            } else {
                let play = self.play(hand, left - 1, key, self.exclude);
                if self.das && self.can_double(hand) {
                    play.max(self.hit(hand, left - 1, key, self.exclude, true))
                } else {
                    play
                }
            };
            self.shoe[i] += 1;
            ev += n as f64 / left as f64 * value;
        }
        2. * ev
    }

    /// Price all available actions and return advice with the displayed total and dealer bust probability.
    pub fn evaluate(&mut self, pos: &Position) -> Result<Value, String> {
        let rules = &pos.rules;
        let cards = &pos.player;
        let splits = rules["maxSplits"].as_u64().unwrap_or(1);
        if cards.len() < 2 || cards.len() > 22 || pos.shoe.iter().any(|n| *n > 128) || splits > 3 {
            return Err("Invalid hand, shoe or split limit".into());
        }
        self.up = index(&pos.dealer_up)?;
        self.h17 = rules["hitSoft17"] == true;
        self.das = rules["doubleAfterSplit"] == true;
        self.resplit_aces = rules["allowResplitAces"] == true;
        self.draw_aces = rules["allowDrawAfterSplitAces"] == true;
        self.shoe = pos.shoe;
        self.dealer.fill((0, [0.; 7]));
        self.hands.fill((0, 0.));
        let mut h = Hand { low: 0, ace: false };
        for card in cards {
            h = h.add(index(card)?);
        }
        let total = h.total();
        let left = self.shoe.iter().sum::<u16>();
        let bust = self.outcomes(left, 0, NONE)[5];
        let two = cards.len() == 2;
        if two && total == 21 && pos.splits_taken == 0 {
            let pays = rules["blackjackPays"].as_f64().unwrap_or(1.5);
            let push = if rules["european"] == true && [0, 9].contains(&self.up) {
                self.shoe[9 - self.up] as f64 / left.max(1) as f64
            } else {
                0.
            };
            return Ok(
                json!({"total":total,"dealerBust":bust,"best":"stand","isBlackjack":true,
                "ev":{"stand":pays * (1. - push)}}),
            );
        }
        self.exclude = if rules["dealerPeeks"] == true
            && [0, 9].contains(&self.up)
            && self.shoe[9 - self.up] > 0
        {
            9 - self.up
        } else {
            NONE
        };
        let p = if self.exclude == NONE {
            0.
        } else {
            self.shoe[self.exclude] as f64 / left as f64
        };
        let mut values = vec![
            ("stand", self.stand(h, left, 0, NONE)),
            ("hit", self.hit(h, left, 0, NONE, false)),
        ];
        self.restriction = rules["doubleDownRestriction"]
            .as_str()
            .unwrap_or("any")
            .to_owned();
        if !matches!(
            self.restriction.as_str(),
            "any" | "hard9to11" | "hard10or11" | "hard9to11AndSoft" | "none"
        ) {
            return Err("Invalid double rule".into());
        }
        let double = self.can_double(h);
        if two && rules["allowDoubleDown"] == true && double {
            values.push((
                "double",
                (1. - p) * self.hit(h, left, 0, self.exclude, true) - p,
            ));
        }
        if two && index(&cards[0])? == index(&cards[1])? && splits > pos.splits_taken as u64 {
            let rank = index(&cards[0])?;
            let remaining = splits as u8 - pos.splits_taken - 1;
            let value = if rules["dependentSplits"] == true {
                let mut tree = SplitTree {
                    rank,
                    cache: HashMap::new(),
                    started: std::time::Instant::now(),
                };
                tree.next(self, left, 0, 2, remaining)?
            } else {
                self.pair(rank, left, 0, remaining)
            };
            values.push(("split", (1. - p) * value - p));
        }
        if two && rules["lateSurrender"] == true && rules["european"] != true {
            // Surrender comes after the peek, so a dealer natural still takes the whole bet.
            values.push(("surrender", (1. - p) * -0.5 - p));
        }
        let mut best = values[0];
        let mut ev = json!({});
        for (name, value) in values {
            ev[name] = json!(value);
            if value > best.1 {
                best = (name, value);
            }
        }
        Ok(json!({"best":best.0,"ev":ev,"isBlackjack":false,"total":total,"dealerBust":bust}))
    }
}

struct SplitTree {
    started: std::time::Instant,
    rank: usize,
    cache: HashMap<(u64, u8, u8, bool), f64>,
}

impl SplitTree {
    /// Continue the pending split hands with the cards actually left by prior hands and a shared resplit allowance.
    fn next(
        &mut self,
        solver: &mut Solver,
        left: u16,
        removed: u64,
        pending: u8,
        spare: u8,
    ) -> Result<f64, String> {
        if pending == 0 {
            return Ok(0.);
        }
        let hand = Hand {
            low: self.rank + 1,
            ace: self.rank == 0,
        };
        self.branch(solver, hand, left, removed, pending - 1, spare, false)
    }

    /// Value a forced first draw or an optional hit, conditioning each draw on the dealer peek.
    fn branch(
        &mut self,
        s: &mut Solver,
        h: Hand,
        left: u16,
        removed: u64,
        waiting: u8,
        spare: u8,
        double: bool,
    ) -> Result<f64, String> {
        let key = (h.key(removed, s.exclude), waiting, spare, double);
        if let Some(v) = self.cache.get(&key) {
            return Ok(*v);
        }
        if self.cache.len() > 600_000 || left <= 1 || self.started.elapsed().as_secs() >= 3 {
            return Err("Dependent split exceeds the analysis limit. No action selected.".into());
        }
        let first = h.low == self.rank + 1;
        let mut ev = 0.;
        for i in 0..10 {
            let n = s.shoe[i];
            if n == 0 {
                continue;
            }
            let probability = if s.exclude == NONE {
                n as f64 / left as f64
            } else {
                let available = left - s.shoe[s.exclude];
                if available == 0 {
                    return Err("No possible dealer hole card".into());
                }
                n as f64 * (available - u16::from(i != s.exclude)) as f64
                    / (available as f64 * (left - 1) as f64)
            };
            if probability == 0. {
                continue;
            }
            s.shoe[i] -= 1;
            let hand = h.add(i);
            let rem = removed + draw(i);
            let future = self.next(s, left - 1, rem, waiting, spare)?;
            let mut best =
                future + (if double { 2. } else { 1. }) * s.stand(hand, left - 1, rem, s.exclude);
            if !double && hand.total() < 21 && (self.rank != 0 || s.draw_aces) {
                best = best.max(self.branch(s, hand, left - 1, rem, waiting, spare, false)?);
                if first && s.das && s.can_double(hand) {
                    best = best.max(self.branch(s, hand, left - 1, rem, waiting, spare, true)?);
                }
            }
            if first && i == self.rank && spare > 0 && (i != 0 || s.resplit_aces) {
                best = best.max(self.next(s, left - 1, rem, waiting + 2, spare - 1)?);
            }
            s.shoe[i] += 1;
            ev += probability * best;
        }
        self.cache.insert(key, ev);
        Ok(ev)
    }
}
