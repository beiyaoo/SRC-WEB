import test from 'node:test';
import assert from 'node:assert/strict';
import { ScoreHistoryView } from '../public/score-history-view.js';

test('switching from a normal recap to an abnormal or live event removes the previous chart and its controls', () => {
  const host = { hidden: true, children: [], addEventListener() {}, replaceChildren(...children) { this.children = children; } };
  const view = new ScoreHistoryView(host, () => {});
  let draws = 0;
  view.draw = () => { draws++; host.replaceChildren({ chart: view.eventId, controls: true }); };
  const event = { id: 'normal', status: 'ended', tournament: { phase: 'finished', rounds: [] } };
  view.update(event, [], null);
  assert.equal(host.hidden, false); assert.equal(host.children.length, 1); assert.equal(draws, 1);
  for (const reasonType of ['system-fault', 'custom']) {
    view.update({ ...event, id: reasonType, tournament: { ...event.tournament, manualResult: { reasonType, hideScoreHistory: true } } }, [], null);
    assert.equal(host.hidden, true); assert.deepEqual(host.children, []);
    assert.equal(draws, 1, 'a hidden recap never renders replacement chart controls');
    assert.equal(view.model, null, 'the prior event cannot remain interactive through cached chart data');
  }
  view.update({ id: 'live', status: 'live', tournament: { phase: 'playing', rounds: [] } }, [], null);
  assert.equal(host.hidden, true); assert.deepEqual(host.children, []);
  view.update({ ...event, id: 'legacy', tournament: { ...event.tournament, phase: 'archived', manualResult: { revision: 'old' } } }, [], null);
  assert.equal(host.hidden, false); assert.equal(host.children[0].chart, 'legacy'); assert.equal(draws, 2);
});
