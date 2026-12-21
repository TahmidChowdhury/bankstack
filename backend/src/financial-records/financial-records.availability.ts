import { ServiceUnavailableException } from '@nestjs/common';
export const recordsEnabled = () =>
  process.env.FINANCIAL_RECORDS_ENABLED === 'true';
export function requireRecordsEnabled() {
  if (!recordsEnabled())
    throw new ServiceUnavailableException(
      'Financial record changes await migration review and deployment.',
    );
}
