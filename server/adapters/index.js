import codex from './codex.js';
import { cliAdapters } from './cli.js';
import fake from './fake.js';

let claude;
try {
  claude = (await import('./claude.js')).default;
} catch (error) {
  if (error.url !== new URL('./claude.js', import.meta.url).href)
    console.warn('Claude 어댑터를 불러오지 못했습니다.', error.message);
}

export function getAdapters({fakeAgents=process.env.MOYEOTALK_FAKE === '1'}={}) {
  return [claude, codex, ...cliAdapters, ...(fakeAgents ? [fake] : [])].filter(Boolean);
}
export const adapters = getAdapters();
export const getAdapter = id => adapters.find(a=>a.id===id);
export default adapters;
