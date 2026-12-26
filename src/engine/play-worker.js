import { parentPort } from 'node:worker_threads';
import { evaluate } from './evaluate.js';

parentPort.on('message', ({ id, player, dealerUp, shoe, rules, splitsTaken }) => {
  try {
    const result = evaluate(player, dealerUp, shoe, rules, splitsTaken);
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: String(err && err.message) });
  }
});
