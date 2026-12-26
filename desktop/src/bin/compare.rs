use blackjack_advisor::solver::{Position, Solver};
use blackjack_advisor::table::{next, score, Read, Snapshot};
use serde_json::json;
use std::time::Instant;

fn main() {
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
