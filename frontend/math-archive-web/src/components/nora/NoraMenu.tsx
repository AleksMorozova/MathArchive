import { ClickAwayListener, ListItemIcon, ListSubheader, MenuItem, MenuList, Paper, Popper } from '@mui/material';
import FavoriteBorderIcon from '@mui/icons-material/FavoriteBorder';
import AutoStoriesOutlinedIcon from '@mui/icons-material/AutoStoriesOutlined';
import BedtimeOutlinedIcon from '@mui/icons-material/BedtimeOutlined';
import WbSunnyOutlinedIcon from '@mui/icons-material/WbSunnyOutlined';

export type NoraEducationAction = { label: string; run: () => void };

type Props = {
  education?: NoraEducationAction[];
  educationHint?: string;
  assistantUnavailable?: boolean;
  onEducation?: (action: NoraEducationAction) => void;
  anchor: HTMLButtonElement;
  id: string;
  resting: boolean;
  canPet: boolean;
  onClose: (restoreFocus: boolean) => void;
  onPet: () => void;
  onDiary: () => void;
  onRest: () => void;
};

export function NoraMenu({ anchor, id, resting, canPet, onClose, onPet, onDiary, onRest, education, educationHint, assistantUnavailable, onEducation }: Props) {
  return <Popper open anchorEl={anchor} placement="top-end" sx={{ zIndex: (theme) => theme.zIndex.drawer + 1 }}
    modifiers={[{ name: 'offset', options: { offset: [0, 14] } },
      { name: 'flip', options: { fallbackPlacements: ['bottom-end', 'top-start', 'bottom-start'] } },
      { name: 'preventOverflow', options: { padding: 12 } }]}>
    <ClickAwayListener onClickAway={(event) => {
      if (event.target instanceof Node && !anchor.contains(event.target)) onClose(false);
    }}>
      <Paper elevation={3} sx={{ color: '#173657', bgcolor: '#fffaf1', border: '1px solid #e8dcca', borderRadius: '14px',
        minWidth: 212, maxWidth: 'calc(100vw - 24px)', maxHeight: 'calc(100dvh - 24px)', overflowY: 'auto',
        '@media (pointer: coarse)': { '& .MuiMenuItem-root': { minHeight: 44 } },
        '& .MuiListItemIcon-root': { minWidth: 32, color: 'inherit' } }}>
        <MenuList ref={focusFirstAction} id={id} aria-label="Меню маскота" dense onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); onClose(true); }
          if (event.key === 'Tab') onClose(true);
        }}>
          <ListSubheader disableSticky sx={{ bgcolor: 'transparent', fontWeight: 700, lineHeight: 1.5, py: 0.75, color: 'inherit' }}>
            Привіт! <span aria-hidden="true">🐾</span>
            <span style={{ display: 'block', fontWeight: 400 }}>{educationHint ?? 'Що будемо робити?'}</span>
          </ListSubheader>
          {education?.map(action => <MenuItem key={action.label} onClick={() => onEducation?.(action)}>{action.label}</MenuItem>)}
          {assistantUnavailable && <ListSubheader disableSticky sx={{ lineHeight: 1.5, color: 'text.secondary' }}>AI-помічник зараз недоступний</ListSubheader>}
          <MenuItem disabled={!canPet} onClick={onPet}><ListItemIcon><FavoriteBorderIcon fontSize="small" /></ListItemIcon>Погладити</MenuItem>
          <MenuItem onClick={onDiary}><ListItemIcon><AutoStoriesOutlinedIcon fontSize="small" /></ListItemIcon>Наші пригоди</MenuItem>
          <MenuItem onClick={onRest}><ListItemIcon>{resting ? <WbSunnyOutlinedIcon fontSize="small" /> : <BedtimeOutlinedIcon fontSize="small" />}</ListItemIcon>
            {resting ? 'Розбудити' : 'Дати відпочити'}
          </MenuItem>
        </MenuList>
      </Paper>
    </ClickAwayListener>
  </Popper>;
}

function focusFirstAction(list: HTMLUListElement | null) {
  list?.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
}
