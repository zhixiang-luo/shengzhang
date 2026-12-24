// The hook is called once per scenario. State updates are observed through refs and events, without rendering.
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
// Resolve outside Vite's socket alias. Only use the library's synchronous pre-open check.
const RealSocket = createRequire(new URL('../../../services/api/package.json', import.meta.url))('ws');
export const log = [];
export const useRef = current => ({ current });
export const useCallback = fn => fn;
export const useEffect = () => {};
export const useState = initial => [typeof initial === 'function' ? initial() : initial,
  value => { if (initial === 'idle') log.push('phase:' + value); }];
export const Animated = { Value: class { setValue() {} } };
export const getRecordingPermissionsAsync = async () => ({ granted: true, status: 'granted' });
export const requestRecordingPermissionsAsync = getRecordingPermissionsAsync;
export const useAudioStream = () => ({ stream: {
  start: async () => log.push('mic:start'), stop: () => log.push('mic:stop'),
} });
export const useDatabase = () => ({});
export const listCategories = () => [{ id: 'food', type: 'expense', name: '餐饮', parentId: null }];
export const trackAnalyticsEvent = (name, properties) => log.push(name + (properties?.reason ? ':' + properties.reason : ''));
export const getVoiceStreamUrl = async () => 'local-fake';
export const createVoiceOperationId = () => 'synthetic-operation';
export const parseVoiceTranscript = async transcript => {
  log.push('parse');
  return { requestId: 'synthetic', transcript, entries: [{ type: 'expense', categoryPath: ['餐饮'], amountMinor: 2000 }], latencyMs: 12 };
};
export const useVoiceResultStore = { getState: () => ({ setResult: () => log.push('result:ready') }) };
export class WebSocketServer extends EventEmitter {}
export default class FakeSocket extends EventEmitter {
  static OPEN = 1;
  static CONNECTING = 0;
  static latest;
  readyState = 0;
  constructor() { super(); FakeSocket.latest = this; }
  open() { this.readyState = 1; this.emit('open'); }
  receive(type, text = '') { this.onmessage?.({ data: JSON.stringify({ type, text }) }); }
  send(data) {
    if (this.readyState === RealSocket.CONNECTING) return RealSocket.prototype.send.call(this, data);
    if (typeof data === 'string') log.push('send:' + JSON.parse(data).type);
  }
  close() { this.readyState = 3; }
}
