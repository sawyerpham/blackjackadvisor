use blackjack_advisor::recognition::Reader;
use blackjack_advisor::solver::{Position, Solver};
use blackjack_advisor::table::{next, score, Read, Snapshot};
use blackjack_advisor::text;
use serde_json::{json, Value};
use std::io::{BufRead, Read as _, Write};
use std::time::Instant;

/// Answer controller tests with the packaged reader, scorer and planner. Raw image bytes follow their header line.
fn serve() {
    let mut input = std::io::stdin().lock();
    let mut solver = Solver::default();
    let mut reader = Reader::default();
    let mut line = String::new();
    while input.read_line(&mut line).unwrap() > 0 {
        let command: Value = serde_json::from_str(&line).unwrap();
        line.clear();
        let mut bytes = vec![0; command["size"].as_u64().unwrap_or(0) as usize];
        input.read_exact(&mut bytes).unwrap();
        let result = match command["op"].as_str() {
            Some("train") => reader.train(&bytes).map(|_| Value::Null),
            Some("recognize") => reader.read(&bytes).map(|hands| json!(hands)),
            Some("text") => text::read(&bytes).map(|lines| json!(lines)),
            Some("score") => serde_json::from_value(command)
                .map_err(|e| e.to_string())
                .and_then(|read| score(&mut solver, read)),
            Some("next") => serde_json::from_value(command)
                .map_err(|e| e.to_string())
                .map(|step| json!(next(step))),
            _ => Err("Unknown command".into()),
        };
        let reply = result.map_or_else(|e| json!({ "error": e }), |v| json!({ "result": v }));
        println!("{reply}");
        std::io::stdout().flush().unwrap();
    }
}

fn main() {
    if std::env::args().any(|arg| arg == "--serve") {
        return serve();
    }
    if std::env::args().any(|arg| arg == "--table") {
        let (positions, steps): (Vec<Read>, Vec<Snapshot>) =
            serde_json::from_reader(std::io::stdin()).unwrap();
        let mut solver = Solver::default();
        let stats: Vec<_> = positions
            .into_iter()
            .map(|p| score(&mut solver, p).unwrap())
            .collect();
        let actions: Vec<_> = steps.into_iter().map(next).collect();
        println!("{}", json!({"stats":stats,"actions":actions}));
        return;
    }
    let input: Vec<Position> = serde_json::from_reader(std::io::stdin()).unwrap();
    let mut solver = Solver::default();
    let start = Instant::now();
    let results: Vec<_> = input.iter().map(|p| solver.evaluate(p).unwrap()).collect();
    let ms = start.elapsed().as_secs_f64() * 1000.;
    println!("{}", json!({"ms":ms,"results":results}));
}
