import type { HazardKind } from '../contracts';
import { hazardName, hazardTone } from '../lib/format';

/** A hazard named on its tint, in its colour. Severe wording and colour at the severe threshold. */
export function HazardChip({ kind, severe }: { kind: HazardKind; severe: boolean }) {
  return <span class={`chip chip--${hazardTone(kind, severe)}`}>{hazardName(kind, severe)}</span>;
}
