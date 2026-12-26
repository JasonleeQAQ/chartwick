import { t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import './messages';

export async function copy(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('twostep.copied'), timeout: 2000 });
}

export const saveCodes = (codes: readonly string[]): void => saveFile(`Chartwick ${t('twostep.codes.file')}.txt`, `Chartwick ${location.host}\n${codes.join('\n')}\n`);
