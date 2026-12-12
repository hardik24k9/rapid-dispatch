import type { BookingPriority, BookingStatus } from '@rapid-dispatch/contracts';

import { Badge } from '../../../components/ui/Badge';
import {
  PRIORITY_LABELS,
  PRIORITY_TONES,
  STATUS_LABELS,
  STATUS_TONES,
} from '../booking-presentation';

export function PriorityBadge({ priority }: { priority: BookingPriority }) {
  return <Badge tone={PRIORITY_TONES[priority]}>{PRIORITY_LABELS[priority]}</Badge>;
}

export function StatusBadge({ status }: { status: BookingStatus }) {
  return (
    <Badge tone={STATUS_TONES[status]} shape="pill">
      {STATUS_LABELS[status]}
    </Badge>
  );
}
