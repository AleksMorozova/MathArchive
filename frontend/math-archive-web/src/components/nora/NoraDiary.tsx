import { Button, Stack } from '@mui/material';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import FunctionsOutlinedIcon from '@mui/icons-material/FunctionsOutlined';
import ScienceOutlinedIcon from '@mui/icons-material/ScienceOutlined';
import { Link } from 'react-router-dom';
import { documentTypeLabels } from '../../constants/documentTypes';
import { materialTime, materialUrl, type MaterialEntry } from './noraMaterials';
import { noraAsset } from './noraAnimations';

const dates = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeStyle: 'short' });

export function groupMaterials(materials: readonly MaterialEntry[], now = new Date()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const groups = [
    { label: 'Сьогодні', items: [] as MaterialEntry[] },
    { label: 'Вчора', items: [] as MaterialEntry[] },
    { label: 'Раніше', items: [] as MaterialEntry[] }
  ];
  for (const item of materials) {
    const time = materialTime(item);
    groups[time >= +today ? 0 : time >= +yesterday ? 1 : 2].items.push(item);
  }
  return groups.filter(({ items }) => items.length);
}

export function NoraDiary({ materials, enabled, onNavigate, onRemove }: {
  materials: MaterialEntry[]; enabled: boolean;
  onNavigate: () => void; onRemove: (id: string) => void;
}) {
  return <section className="nora-diary-page">
    <h2>Нещодавно переглянуті матеріали</h2>
    {materials.length === 0 ? <div className="nora-diary-empty">
      <img src={noraAsset('idle-static.png')} alt="" width="104" height="104" />
      <h3>Наші пригоди тільки починаються!</h3>
      <p>{enabled ? 'Переглядай навчальні матеріали, а я запам’ятаю, до яких ти захочеш повернутися.' :
        'Запис історії призупинено. Ти можеш переглядати навчальні матеріали як завжди.'}</p>
      <Button component={Link} variant="contained" to="/materials" onClick={onNavigate}>До навчальних матеріалів</Button>
    </div> : groupMaterials(materials).map(({ label, items }) => <section key={label}>
      <h3>{label}</h3>
      <div className="nora-materials-grid">
        {items.map((item) => {
          const Icon = item.documentType === 'InteractiveTrainer' ? ScienceOutlinedIcon :
            item.documentType === 'Formula' ? FunctionsOutlinedIcon : DescriptionOutlinedIcon;
          const timestamp = materialTime(item);
          const grade = item.trainerGrades && item.trainerGrades.length > 1 ? `${item.trainerGrades.join(', ')} класи`
            : item.grade ? `${item.grade} клас` : item.documentType === 'InteractiveTrainer' ? '' : 'Загальний матеріал';
          return <article className="nora-material-card" key={item.documentId}>
            <div className="nora-material-heading"><Icon aria-hidden="true" /><strong>{item.title}</strong></div>
            <p>{[grade, item.topic || documentTypeLabels[item.documentType]].filter(Boolean).join(' · ')}</p>
            <time dateTime={new Date(timestamp).toISOString()}>
              {dates.format(timestamp)}
            </time>
            <Stack direction="row" gap={.5} flexWrap="wrap">
              {item.unavailable ? <>
                <p>Цей матеріал більше недоступний.</p>
                <Button size="small" onClick={() => onRemove(item.documentId)}>Прибрати запис</Button>
              </> : <Button component={Link} size="small" to={materialUrl(item.documentId)}
                state={{ fromNoraHistory: true }} onClick={(event) => {
                  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) onNavigate();
                }}>Відкрити знову</Button>}
            </Stack>
          </article>;
        })}
      </div>
    </section>)}
  </section>;
}
