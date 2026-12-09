import { useEffect, useState } from 'react';
import { Button, IconButton } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';

const sessionKey = 'mathArchiveNoraRecentMaterialsHint';
let shownWithoutStorage = false;

export function NoraHistoryHint({ onOpen }: { onOpen: () => void }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let dismiss: number;
    const show = window.setTimeout(() => {
      try {
        if (sessionStorage.getItem(sessionKey)) return;
        sessionStorage.setItem(sessionKey, '1');
      } catch {
        if (shownWithoutStorage) return;
        shownWithoutStorage = true;
      }
      setVisible(true);
      dismiss = window.setTimeout(() => setVisible(false), 10_000);
    }, 2500);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(dismiss);
    };
  }, []);

  return visible && <div className="nora-history-hint">
    <span>Продовжимо навчання?</span>
    <Button size="small" onClick={onOpen}>Нещодавні матеріали</Button>
    <IconButton size="small" aria-label="Закрити підказку" onClick={() => setVisible(false)}>
      <CloseIcon fontSize="small" />
    </IconButton>
  </div>;
}
