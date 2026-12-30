import { blockRuleFor, getBlocks, type BlockSummary } from '../../lib/dataModel';
import { useAppStore } from '../../store/appStore';
import type { BlockRule } from '../../types';

/** What a rule does to this event, worked out from the numbers. */
function effect(block: BlockSummary, rule: BlockRule, people: number): { text: string; bad?: boolean } {
  if (rule.mode === 'limit') {
    const room = people * rule.max;
    return room < block.capacity
      ? { text: `Too tight: ${block.capacity} slots, but only ${room} can be taken`, bad: true }
      : { text: `${block.capacity} slots shared by up to ${people} people` };
  }
  const spare = block.capacity - people;
  if (spare < 0) return { text: `${block.capacity} slots for ${people} people, so it fills like any other shifts` };
  return { text: spare === 0 ? 'Exactly one each' : `One each, with ${spare} ${spare === 1 ? 'slot' : 'slots'} left over` };
}

export function BlockRules() {
  const shifts = useAppStore(s => s.shifts);
  const people = useAppStore(s => s.volunteers.length);
  const settings = useAppStore(s => s.settings);
  const update = useAppStore(s => s.updateSettings);
  const blocks = getBlocks(shifts);
  if (blocks.length === 0) return null;

  const setRule = (name: string, value: string) => update({
    blockRules: {
      ...settings.blockRules,
      [name]: value === 'all' ? { mode: 'full-camp' } : { mode: 'limit', max: Number(value) }
    }
  });

  return (
    <section aria-labelledby="blocks">
      <h2 id="blocks" className="text-2xl font-bold sm:text-3xl">Blocks</h2>
      <ul className="mt-4 border-t border-line">
        {blocks.map((block, i) => {
          const rule = blockRuleFor(block.name, settings.blockRules);
          const result = effect(block, rule, people);
          const most = Math.max(block.shifts.length, rule.mode === 'limit' ? rule.max : 1);
          return (
            <li key={block.name} className="grid items-center gap-x-6 gap-y-2 border-b border-line py-3 sm:grid-cols-[1fr_14rem_1.5fr]">
              <label htmlFor={`block-${i}`} className="font-semibold break-words">
                {block.name} <span className="font-normal text-soft">{block.shifts.length} {block.shifts.length === 1 ? 'shift' : 'shifts'}</span>
              </label>
              <select
                id={`block-${i}`} aria-describedby={`block-${i}-effect`} className="input w-full"
                value={rule.mode === 'full-camp' ? 'all' : rule.max}
                onChange={e => setRule(block.name, e.target.value)}
              >
                <option value="all">Everyone takes one</option>
                {Array.from({ length: most }, (_, n) => <option key={n} value={n + 1}>At most {n + 1} each</option>)}
              </select>
              <p id={`block-${i}-effect`} className={`text-sm ${result.bad ? 'font-semibold text-bad' : 'text-soft'}`}>{result.text}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
