// The six kinds of curated milestones. Shared by distillation (validation) and rendering.

export const MILESTONE_TYPES = [
  ['direction', '方向调整'],
  ['decision', '决策'],
  ['requirement', '需求变更'],
  ['milestone', '里程碑'],
  ['pitfall', '踩坑结论'],
  ['open', '待定问题'],
];

export const TYPE_ORDER = MILESTONE_TYPES.map(([id]) => id);
export const TYPE_LABEL = Object.fromEntries(MILESTONE_TYPES);

const TYPE_IDS = new Set(TYPE_ORDER);
// label -> id, plus a few synonyms the model may write
const TYPE_ALIASES = Object.fromEntries([
  ...MILESTONE_TYPES.map(([id, label]) => [label, id]),
  ['方向', 'direction'],
  ['转向', 'direction'],
  ['需求', 'requirement'],
  ['阶段成果', 'milestone'],
  ['进展', 'milestone'],
  ['踩坑', 'pitfall'],
  ['教训', 'pitfall'],
  ['问题', 'pitfall'],
  ['待定', 'open'],
  ['待办', 'open'],
  ['todo', 'open'],
  ['question', 'open'],
]);

/** Accept an id, the Chinese label or a common synonym; returns the id or null. */
export function normalizeType(value) {
  const key = String(value ?? '').trim().toLowerCase();
  if (!key) return null;
  if (TYPE_IDS.has(key)) return key;
  return TYPE_ALIASES[key] || null;
}

export function typeLabel(type) {
  return TYPE_LABEL[type] || type;
}
