// Deterministic "low value" detection so trivial turns never reach the model or the page.
// Raw storage keeps everything; the flag is recomputed on every sync.

const ACK = new Set([
  '继续', '好', '好的', '嗯', '嗯嗯', '可以', '行', '谢谢', '感谢', '收到', '没问题', '开始', '试试', '继续吧',
  '继续做', '好的继续', '好继续', '行吧', '对', '是的', '是啊', '没错', 'ok', 'okay', 'thanks', 'thankyou',
  'yes', 'no', 'yep', 'nope', 'go', 'goon', 'continue', 'next', '辛苦了', '厉害', '牛', '好的谢谢', '多谢',
]);

const QUESTION = /(吗|呢|怎么|为什么|为何|是什么|什么是|哪个|哪些|如何|能不能|可不可以|是不是|有没有|咋|啥)/;

export function normUser(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * Decide whether a turn is low-value for distillation/display.
 * turn: { user, assistant, toolCalls }; prevTurn: the preceding turn of the same session, if any.
 * Returns { low, reason } with reason in: no-user-text | empty | ack | duplicate | tool-only | qa | ''.
 */
export function classifyTurn(turn, prevTurn = null) {
  const user = String(turn.user ?? '').trim();
  const ai = String(turn.assistant ?? '').trim();
  const tools = Number(turn.toolCalls) || 0;
  const n = normUser(user);

  if (!user) return { low: true, reason: 'no-user-text' };
  if (!n && !ai && !tools) return { low: true, reason: 'empty' };
  if (ACK.has(n) || n.length === 1) return { low: true, reason: 'ack' };
  if (prevTurn && normUser(prevTurn.user) === n) return { low: true, reason: 'duplicate' };
  if (!ai) return { low: true, reason: 'tool-only' };
  const isQuestion = /[?？]\s*$/.test(user) || QUESTION.test(user);
  if (isQuestion && tools === 0) return { low: true, reason: 'qa' };
  return { low: false, reason: '' };
}
