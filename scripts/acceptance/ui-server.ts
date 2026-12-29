import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { createApp } from '../../apps/server/src/app.js';
import { createInteraction, interactionResponse } from '../../apps/desktop/src/interactions.js';
const directory = await mkdtemp(join(tmpdir(), 'codex-ui-acceptance-'));
const token = 'synthetic-acceptance-token';
const server = await createApp({ databasePath: join(directory, 'state.sqlite'), accessToken: token, logger: false });
const task = { id: 'synthetic-thread', title: '移动端验收任务', status: 'needs_action', runtimeStatus: 'idle', activeFlags: [], freshness: 'fresh', source: 'thread', plan: [], updatedAt: new Date().toISOString(), changedAt: new Date().toISOString() };
let localSequence = 1;
let controllerSocket: WebSocket | undefined;
server.app.websocketServer.on('connection', peer => peer.on('message', raw => {
  const value = JSON.parse(String(raw)); if (value.type === 'role') controllerSocket = peer;
}));
server.app.post('/acceptance/state', async (request, reply) => {
  const status = (request.body as { status: string }).status;
  if (!['running','needs_action','failed','completed'].includes(status)) return reply.code(400).send({ error: 'invalid status' });
  const now = new Date().toISOString();
  await server.app.inject({ method: 'POST', url: '/codex-assistant/api/v4/events', headers: { authorization: `Bearer ${token}` }, payload: { protocolVersion: 'codex-assistant.v4', deviceId: 'synthetic', localSequence: ++localSequence, occurredAt: now, trace: { traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef' }, task: { ...task, status, updatedAt: now, changedAt: now } } });
  return { updated: true };
});
server.app.delete('/acceptance/task', async (_request, reply) => {
  const result = await server.app.inject({ method: 'DELETE', url: `/codex-assistant/api/v4/tasks/${task.id}`, headers: { authorization: `Bearer ${token}` } });
  if (result.statusCode !== 200) return reply.code(500).send({ error: 'synthetic task removal failed' });
  return { removed: true };
});
server.app.post('/acceptance/disconnect', async () => {
  for (const peer of server.app.websocketServer.clients) if (peer !== controllerSocket) peer.close(1013, 'Synthetic backpressure test');
  return { closed: true };
});
// 使用真实尺寸的彩色图像；1px 测试图无法证明手机端确实绘制了可见预览。
const previewBytes = await readFile(new URL('./fixtures/visible-preview.png', import.meta.url));
const pending = createInteraction({ id: 9, method: 'mcpServer/elicitation/request', params: { threadId: task.id, serverName: 'acceptance', mode: 'form', message: '选择本次验证范围', requestedSchema: { type: 'object', required: ['checks', 'note'], properties: { checks: { type: 'array', title: '验证范围', description: '可以选择多项', minItems: 2, items: { type: 'string', enum: ['连接', '设置', '消息'] } }, note: { type: 'string', title: '补充说明', description: '填写本次验证说明' } } } } })!;
await server.app.listen({ host: '127.0.0.1', port: 33241 });
const previewUpload = await server.app.inject({ method: 'POST', url: '/codex-assistant/api/v4/media', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-codex-media-name': encodeURIComponent('验收图片.png'), 'x-codex-media-type': 'image/png' }, payload: previewBytes });
if (previewUpload.statusCode !== 201) throw new Error(`Synthetic media fixture upload failed: ${previewUpload.statusCode}`);
const previewMedia = (previewUpload.json() as { media: Record<string, unknown> }).media;
const textBytes = Buffer.from('本地文本附件预览成功。\n第二行内容保留。', 'utf8');
const textUpload = await server.app.inject({ method: 'POST', url: '/codex-assistant/api/v4/media', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-codex-media-name': encodeURIComponent('验收文本.txt'), 'x-codex-media-type': 'text/plain' }, payload: textBytes });
if (textUpload.statusCode !== 201) throw new Error(`Synthetic text media fixture upload failed: ${textUpload.statusCode}`);
const textMedia = (textUpload.json() as { media: Record<string, unknown> }).media;
const failedMedia = { name: '验收失败.txt', mimeType: 'text/plain', byteLength: 20, status: 'unavailable', reason: 'transfer_failed', errorCode: 'relay_unavailable' };
await server.app.inject({ method: 'POST', url: '/codex-assistant/api/v4/events', headers: { authorization: `Bearer ${token}` }, payload: { protocolVersion: 'codex-assistant.v4', deviceId: 'synthetic', localSequence: 1, occurredAt: new Date().toISOString(), trace: { traceId: '0123456789abcdef0123456789abcdef', spanId: '0123456789abcdef' }, task } });
const ws = new WebSocket('ws://127.0.0.1:33241/codex-assistant/api/v4/stream');
const send = (v: unknown) => ws.send(JSON.stringify(v));
ws.on('open', () => send({ type: 'auth', protocolVersion: 'codex-assistant.v4', token }));
ws.on('message', async data => {
  const m = JSON.parse(String(data));
  if (m.type === 'authenticated') { send({ type: 'subscribe', protocolVersion: 'codex-assistant.v4', after: 0 }); send({ type: 'role', protocolVersion: 'codex-assistant.v4', role: 'desktop' }); send(pending.request); }
  if (m.type === 'interaction.submit') {
    try {
      const official = interactionResponse(pending, m.value);
      await writeFile('artifacts/acceptance/android-roundtrip.json', JSON.stringify({ received: true, officialResponseValidated: true, cancelled: official.cancel }, null, 2));
      send({ type: 'interaction.result', protocolVersion: 'codex-assistant.v4', requestId: m.requestId, threadId: m.threadId, status: official.cancel ? 'cancelled' : 'submitted' });
    } catch { send({ type: 'interaction.result', protocolVersion: 'codex-assistant.v4', requestId: m.requestId, threadId: m.threadId, status: 'failed', error: '请选择至少两项并填写说明' }); }
  }
  if (m.type === 'detail') send({ type: 'detail', protocolVersion: 'codex-assistant.v4', requestId: m.requestId, threadId: m.threadId, turns: [{id:'synthetic-turn',status:'completed',items:[{type:'agentMessage',text:'合成验收摘要：连接、详情和消息回执可用。'}],mobileMedia:[previewMedia,textMedia,failedMedia]},{id:'synthetic-link-turn',status:'completed',items:[{type:'agentMessage',text:'[打开测试页面](http://127.0.0.1:33241/)'}]}], media:[previewMedia,textMedia,failedMedia] });
  if (m.type === 'send') send({ type: 'result', protocolVersion: 'codex-assistant.v4', requestId: m.requestId, threadId: m.threadId, status: 'started' });
});
console.log('Synthetic UI acceptance server ready on loopback port 33241');
process.on('SIGINT', async () => { ws.terminate(); await server.close(); await rm(directory, { recursive: true, force: true }); process.exit(); });
