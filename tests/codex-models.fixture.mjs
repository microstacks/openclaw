import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const threadId = 'fixture-thread';
let useTools;
const emit = (method, params) => send({ method, params: { threadId, ...params } });
function complete(delta) {
  emit('item/agentMessage/delta', { delta });
  emit('turn/completed', { turn: { status: 'completed' } });
}
assert.ok(process.argv.includes('forced_login_method="chatgpt"'));
assert.equal(process.env.OPENAI_API_KEY, undefined);
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const reply = result => send({ id, result });
  if (method === 'thread/unsubscribe') { await delay(100); reply({}); }
  else if (method === 'initialize' || method === 'turn/interrupt') reply({});
  else if (method === 'account/read') reply({ account: { type: 'chatgpt' } });
  else if (method === 'model/list') reply({ data: [{ model: 'fixture-plan-model', displayName: 'Plan Model' }] });
  else if (method === 'thread/start') {
    assert.equal(params.sandbox, 'read-only');
    useTools = Boolean(params.dynamicTools?.length);
    if (useTools) assert.deepEqual(params.dynamicTools.map(tool => tool.name), ['lookup_status']);
    reply({ thread: { id: threadId } });
  } else if (method === 'turn/start') {
    reply({ turn: { id: 'fixture-turn' } });
    if (useTools) send({ id: 'tool-request', method: 'item/tool/call', params: {
      threadId, callId: 'fixture-call', tool: 'lookup_status', arguments: { item: 'alpha' },
    } });
    else complete('ChatGPT streamed a reply.');
  } else if (id === 'tool-request') {
    assert.equal(result.success, true);
    assert.match(result.contentItems[0].text, /fixture-ready/);
    complete('ChatGPT received the tool result.');
  }
}
