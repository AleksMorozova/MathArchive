import { useMediaQuery } from '@mui/material';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { loadNoraAnimation, noraAnimationNames, noraDuration, noraFrameAt, type NoraAnimation, type NoraPose } from './noraAnimations';
import type { MotionStep, TripKind } from './noraMovement';
import { useNoraActivity, useNoraPointer } from './useNoraActivity';
import { useNoraExploration, useNoraModal } from './useNoraExploration';
import { useNoraRest } from './useNoraRest';
import { NoraHistoryHint } from './NoraHistoryHint';
import type { AssistantDraft } from '../assistant/AssistantSession';
import { NoraMenu, type NoraEducationAction } from './NoraMenu';
import { NoraNotebook } from './NoraNotebook';
import type { useNoraMaterialHistory } from './useNoraMaterialHistory';
import { appearanceLabel, appearanceOptions, resolveAppearance, useKyivDate, type AppearancePreference } from './noraAppearance';
import { NoraSprite, prepareNoraPlayback } from './NoraSprite';
import { defaultNoraSettings, type NoraSettings } from '../../api/noraApi';
import { NoraSeasonalEffect } from './NoraAccessory';
import type { NoraSearch } from './useNoraSearch';
import './nora.css';

const greetings = ['Гав!', 'Привіт!', 'Гарного навчання!', 'Математика — це цікаво!', 'Смаколик буде?'];
const actionDurations = { curious: noraDuration('happy'), happy: 2400, found: 2000 };
const hoverCooldown = 1800;

type SearchReaction = 'digging' | 'found' | 'empty';
type Action = { scope: string } & (
  { kind: 'curious' | 'found' } | { kind: 'happy'; greeting: string }
);
type Props = {
  search: NoraSearch | null;
  settings?: NoraSettings;
  scope?: string;
  quiet?: boolean;
  emptySlot?: HTMLDivElement | null;
  homeSlot?: HTMLDivElement | null;
  blocked?: boolean;
  education?: NoraEducationAction[];
  educationHint?: string;
  assistantUnavailable?: boolean;
  exploreFact?: (draft: AssistantDraft) => void;
  navigationKey?: string;
  download?: object | null;
  history: ReturnType<typeof useNoraMaterialHistory>;
};

export function Nora({ search, scope = '/', quiet = false, emptySlot, homeSlot, blocked = false, navigationKey = scope, download, history, settings = defaultNoraSettings, education, educationHint, assistantUnavailable, exploreFact }: Props) {
  const mode = settings.behaviorMode;
  const [menu, setMenu] = useState<HTMLButtonElement | null>(null);
  const [heldTransform, setHeldTransform] = useState<string>();
  const [manualRest, setManualRest] = useState(false);
  const [pendingPet, setPendingPet] = useState(false);
  const [debugBlocked, setDebugBlocked] = useState(false);
  const [debugGeometry, setDebugGeometry] = useState(false);
  const [geometry, setGeometry] = useState('');
  const menuId = useId();
  const [action, setAction] = useState<Action | null>(null);
  const lastGreeting = useRef<string | null>(null);
  const lastHover = useRef(-Infinity);
  const handledDownload = useRef<object | null>(null);
  const pendingSearch = useRef<NoraSearch | null>(null);
  const diggingStarted = useRef(false);
  const diggingReadyAt = useRef<number>(undefined);
  const completedSearch = useRef<object>(undefined);
  const [reaction, setReaction] = useState<{ search: NoraSearch; state: SearchReaction } | null>(null);
  const petRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const moverRef = useRef<HTMLDivElement>(null);

  const restoreDiaryFocus = useRef(false);
  const [diaryOpen, setDiaryOpen] = useState(false);
  const [trip, setTrip] = useState<{ kind: TripKind; scope: string } | null>(null);
  const [previewPose, setPreviewPose] = useState<NoraAnimation | null>(null);
  const [previewFrame, setPreviewFrame] = useState<number>();
  const [frameSample, setFrameSample] = useState('');
  const [previewTransition, setPreviewTransition] = useState<{ current: NoraPose; previous?: NoraPose }>({ current: 'idle' });
  const [portalHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'nora-mount';
    return host;
  });
  const fallbackSlot = useRef<HTMLDivElement>(null);
  const localDate = useKyivDate();
  const [previewAppearance, setPreviewAppearance] = useState<AppearancePreference | null>(null);
  const [previewDate, setPreviewDate] = useState('');
  const [previewLeft, setPreviewLeft] = useState(false);
  const [previewStatic, setPreviewStatic] = useState(false);
  const pointerMotion = useMediaQuery('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  const wideScreen = useMediaQuery('(min-width: 1440px) and (min-height: 560px)');
  const wideMaterials = useMediaQuery('(min-width: 1600px)');
  const touchScreen = useMediaQuery('(any-pointer: coarse)');
  const prefersReducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const preview = import.meta.env.DEV && new URLSearchParams(window.location.search).has('nora-preview');
  const suspended = !settings.isEnabled || blocked || (preview && debugBlocked);
  const modal = useNoraModal(!suspended);
  const { sleeping: idleSleep, pageHidden } = useNoraActivity(!suspended, scope, settings.idleSleep && !quiet);
  const sleeping = manualRest || (settings.idleSleep && !quiet && idleSleep);
  const reducedMotion = prefersReducedMotion || (preview && previewStatic);
  const date = preview && previewDate ? new Date(`${previewDate}T12:00:00Z`) : localDate;
  const appearance = resolveAppearance((preview && previewAppearance) || (settings.appearanceMode === 'automatic' ? 'auto' : settings.selectedAppearance), date);


  const inline = Boolean(emptySlot);
  const slot = inline ? emptySlot : homeSlot;
  useLayoutEffect(() => { (slot ?? fallbackSlot.current)?.appendChild(portalHost); }, [slot, portalHost]);
  useLayoutEffect(() => () => portalHost.remove(), [portalHost]);
  const placement = inline ? 'inline-empty-state'
    : homeSlot && scope === '/' ? 'home-anchor'
    : homeSlot && scope === '/materials' && wideMaterials ? 'materials-sidebar' : 'compact';
  const searchState = settings.searchReaction && !suspended && !pageHidden && !modal && search &&
    (reaction?.search === search || (reaction?.state === 'digging' && search.phase === 'found' &&
      search.intent && reaction.search.intent === search.intent)) ? reaction?.state : undefined;
  const searching = settings.searchReaction && (search?.phase === 'loading' || Boolean(searchState));
  const currentAction = !searching && !modal && !suspended && !menu && action?.scope === scope &&
    (action.kind === 'happy' || (action.kind === 'found' ? settings.downloadReaction : settings.hoverReaction)) ? action : null;
  const canRest = !suspended && !modal && !searching && !currentAction && !diaryOpen;
  const prepare = useCallback((pose: NoraAnimation) => prepareNoraPlayback(pose, appearance), [appearance]);
  const rest = useNoraRest(sleeping, canRest && !reducedMotion && !pageHidden, scope, prepare);
  const roamingAllowed = settings.autonomousExploration && (mode === 'active' || preview) && wideScreen && pointerMotion && !touchScreen && !reducedMotion &&
    !quiet && !suspended && !pageHidden && !inline && !menu && !modal && !searching && !currentAction && !diaryOpen &&
    !sleeping && !pendingPet && rest !== 'waking' && search?.phase !== 'error' && Boolean(homeSlot) && (scope === '/' || wideMaterials);
  const motion = useNoraExploration({ enabled: roamingAllowed && !(preview && previewPose), scope,
    root: rootRef, mover: moverRef, request: trip, prepare });
  const state = searchState ?? currentAction?.kind ??
    (searching || modal ? 'idle' : motion?.animation ??
      (rest ?? (sleeping && canRest ? 'sleeping' : inline ? 'empty' : 'idle')));
  const pose = preview && previewPose ? previewPose : searchState === 'empty' ? 'curious' : currentAction?.kind === 'curious' ? 'happy' : state;

  useEffect(() => {
    if (preview) setPreviewTransition((last) => last.current === pose ? last : { current: pose, previous: last.current });
  }, [pose, preview]);
  const canLook = settings.hoverReaction && pointerMotion && !touchScreen && !reducedMotion && !quiet && !suspended &&
    !pageHidden && !inline && !searching && !modal && !motion && !menu && !sleeping;
  useNoraPointer(canLook && (state === 'idle' || state === 'curious'), petRef);

  useLayoutEffect(() => {
    if (!preview || !debugGeometry) return;
    const measure = () => {
      const home = rootRef.current?.getBoundingClientRect();
      const lane = homeSlot?.getBoundingClientRect();
      const art = moverRef.current?.querySelector('.nora-art')?.getBoundingClientRect();
      const format = (rect: DOMRect | undefined) => rect
        ? `${Math.round(rect.x)}, ${Math.round(rect.y)} · ${Math.round(rect.width)} × ${Math.round(rect.height)}` : '—';
      setGeometry(`Дім ${format(home)} / Зона ${format(lane)} / Спрайт ${format(art)}`);
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { passive: true });
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure);
    };
  }, [preview, debugGeometry, homeSlot, slot, motion, suspended]);

  const message = inline || quiet || menu ? null
    : searchState ? null
    : currentAction?.kind === 'found' ? 'Ось твоя книжечка!'
    : currentAction?.kind === 'happy' ? currentAction.greeting
    : null;
  const petBlocked = modal || searching || suspended;

  useLayoutEffect(() => {
    if (diaryOpen || !restoreDiaryFocus.current) return;
    restoreDiaryFocus.current = false;
    petRef.current?.focus({ preventScroll: true });
  }, [diaryOpen]);

  useEffect(() => {
    setAction(null);
    setTrip(null);
    setManualRest(false);
    setPendingPet(false);
    if (preview) {
      setPreviewPose(null);
      setPreviewFrame(undefined);
      setFrameSample('');
    }
    lastHover.current = -Infinity;
  }, [scope, preview]);


  useEffect(() => {
    if (modal || pageHidden || suspended) {
      setAction(null);
      setTrip(null);
    }
  }, [modal, pageHidden, suspended]);

  useLayoutEffect(() => {
    setMenu(null);
    setHeldTransform(undefined);
  }, [navigationKey, slot, searching, suspended, modal, pageHidden]);

  useLayoutEffect(() => {
    setDiaryOpen(false);
    restoreDiaryFocus.current = false;
  }, [navigationKey]);

  useLayoutEffect(() => {
    if (!suspended) return;
    setDiaryOpen(false);
    setPendingPet(false);
    setManualRest(false);
    restoreDiaryFocus.current = false;
  }, [suspended]);

  useEffect(() => {
    if (menu && heldTransform) {
      const dismiss = () => { setMenu(null); setHeldTransform(undefined); };
      window.addEventListener('scroll', dismiss);
      window.addEventListener('resize', dismiss);
      return () => {
        window.removeEventListener('scroll', dismiss);
        window.removeEventListener('resize', dismiss);
      };
    }
  }, [menu, heldTransform]);

  useEffect(() => {
    if (suspended || modal || pageHidden || !settings.searchReaction || !search) {
      if (search?.intent) completedSearch.current = search.intent;
      pendingSearch.current = null;
      diggingStarted.current = false;
      setReaction(null);
      return;
    }
    if (search.intent && completedSearch.current === search.intent) {
      setReaction(null);
      return;
    }
    let active = true;
    let timer = 0;
    const cancel = () => { active = false; window.clearTimeout(timer); };
    if (search.phase === 'loading') {
      pendingSearch.current = search;
      diggingStarted.current = false;
      diggingReadyAt.current = undefined;
      setAction(null);
      setManualRest(false);

      const dig = () => {
        diggingStarted.current = true;
        setReaction({ search, state: 'digging' });
        if (search.intent) void prepareNoraPlayback('digging', appearance, reducedMotion).then((ready) => {
          if (active && ready) diggingReadyAt.current = Date.now();
        });
      };
      if (search.intent) dig();
      else timer = window.setTimeout(dig, 350);
      return cancel;
    }

    const pending = pendingSearch.current;
    pendingSearch.current = null;
    if (search.intent) completedSearch.current = search.intent;
    if (search.phase === 'error') {
      setReaction(null);
      return;
    }
    if (search.intent) {
      setAction(null);
      setManualRest(false);
      const result = search.phase;
      const pose = result === 'found' ? 'found' : 'curious';
      const resultReady = prepareNoraPlayback(pose, appearance, reducedMotion);
      const showResult = async () => {
        if (await resultReady && active) {
          setReaction({ search, state: result });
          timer = window.setTimeout(() => setReaction(null), noraDuration(pose));
        } else if (active) setReaction(null);
      };
      if (search.phase === 'found' && !reducedMotion) {
        setReaction({ search, state: 'digging' });
        void prepareNoraPlayback('digging', appearance).then((ready) => {
          if (!active) return;
          const remaining = ready ? Math.max(0, noraDuration('digging') - (Date.now() - (diggingReadyAt.current ?? Date.now()))) : 0;
          timer = window.setTimeout(() => void showResult(), remaining);
        });
      } else {
        setReaction(null);
        void showResult();
      }
      return cancel;
    }
    if (!pending || pending.key !== search.key || !diggingStarted.current) return;
    setReaction({ search, state: search.phase });
    timer = window.setTimeout(() => setReaction(null), noraDuration(search.phase === 'found' ? 'found' : 'curious'));
    return cancel;
  }, [search, suspended, modal, settings.searchReaction, pageHidden, appearance, reducedMotion]);

  useEffect(() => {
    if (!download || handledDownload.current === download) return;
    handledDownload.current = download;


    if (settings.downloadReaction && !suspended && !searching && !modal && !pageHidden && !menu && !diaryOpen) setAction({ scope, kind: 'found' });
  }, [download, modal, pageHidden, scope, searching, suspended, menu, diaryOpen, settings.downloadReaction]);

  useEffect(() => {
    if (!currentAction) return;
    const timer = window.setTimeout(() => {
      setAction(null);
      
    }, actionDurations[currentAction.kind]);
    return () => window.clearTimeout(timer);
  }, [currentAction]);

  function pet() {
    const choices = greetings.filter((text) => text !== lastGreeting.current);
    const greeting = choices[Math.floor(Math.random() * choices.length)];
    lastGreeting.current = greeting;
    setAction({ scope, kind: 'happy', greeting });
  }

  useEffect(() => {
    if (!pendingPet || sleeping || rest) return;
    setPendingPet(false);
    if (!petBlocked && !pageHidden) pet();
  }, [pendingPet, sleeping, rest, petBlocked, pageHidden]);

  function closeMenu(focus: boolean) {
    setMenu(null);
    setHeldTransform(undefined);
    if (focus) petRef.current?.focus({ preventScroll: true });
  }

  function openMenu(anchor: HTMLButtonElement) {
    if (menu) { closeMenu(true); return; }
    if (petBlocked) return;
    if (!reducedMotion) void prepare('happy');
    const transform = moverRef.current && getComputedStyle(moverRef.current).transform;
    if (transform && transform !== 'none') setHeldTransform(transform);
    setAction(null);
    setTrip(null);
    setMenu(anchor);
  }

  function requestPet() {
    closeMenu(true);
    if (sleeping || rest === 'waking') {
      setManualRest(false);
      setPendingPet(true);
    } else {
      pet();
    }
  }

  function hover(event: PointerEvent<HTMLButtonElement>) {
    if (!canLook || event.pointerType !== 'mouse' || currentAction || Date.now() - lastHover.current < hoverCooldown) return;
    lastHover.current = Date.now();
    setAction({ scope, kind: 'curious' });
  }

  function closeDiary() {
    restoreDiaryFocus.current = true;
    setDiaryOpen(false);
  }

  const mascot = (
    <div ref={rootRef} className="nora" data-state={state} data-paused={pageHidden}
      data-debug-geometry={preview && debugGeometry || undefined}
      data-placement={placement}
      data-quiet={quiet} data-mode={mode} data-behaviour={motion?.behaviour ?? (searching ? 'searching' : state)}
      data-animation={pose} data-facing={motion?.facing} data-appearance={appearance}>
      <div className="nora-hold" style={{ transform: heldTransform }}>
        <div className="nora-position" ref={moverRef}>
          <button ref={petRef} type="button" className="nora-pet" aria-label="Відкрити меню маскота" aria-haspopup="menu"
            aria-disabled={petBlocked || undefined} aria-expanded={Boolean(menu)} aria-controls={menu ? menuId : undefined}
            onClick={(event) => openMenu(event.currentTarget)} onPointerEnter={hover}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && menu) closeMenu(true);
              if (event.key === 'ArrowDown' && !menu) {
                event.preventDefault();
                openMenu(event.currentTarget);
              }
            }}>
            <span className="nora-facing" data-facing={preview && previewLeft ? 'left' : motion?.facing} style={motion?.peekOffset !== undefined ? {
              '--nora-peek-offset': `${motion.peekOffset}px`
            } as CSSProperties : undefined}>
              <NoraSprite pose={pose} appearance={appearance} frame={preview ? previewFrame : undefined}
                reducedMotion={reducedMotion} seasonalEffects={settings.seasonalEffectsEnabled} />
            </span>
          </button>
          {state === 'happy' && <span className="nora-hearts" aria-hidden="true"><span className="nora-heart">♥</span><span className="nora-heart">♥</span></span>}
          {currentAction?.kind === 'happy' && !pageHidden && !quiet &&
            settings.seasonalEffectsEnabled && <NoraSeasonalEffect key={appearance} appearance={appearance} reducedMotion={reducedMotion} />}
          {message && <span className="nora-message" aria-hidden={state !== 'happy' || undefined}>{message}</span>}
        </div>
      </div>
      {settings.recentMaterialsHint && scope === '/' && homeSlot && wideScreen && !touchScreen && !pageHidden &&
        !suspended && !modal && !menu && !diaryOpen && state === 'idle' && history.enabled && history.materials.some((item) => !item.unavailable) &&
        <NoraHistoryHint onOpen={() => setDiaryOpen(true)} />}
      {menu && !suspended && <NoraMenu anchor={menu} id={menuId} resting={sleeping}
        canPet={!petBlocked} onClose={closeMenu} onPet={requestPet}
        education={education} educationHint={educationHint} assistantUnavailable={assistantUnavailable} onEducation={action => {
          closeMenu(false);
          if (!reducedMotion && !quiet && !sleeping) setAction({ scope, kind: 'curious' });
          action.run();
        }}
        onDiary={() => { closeMenu(false); setDiaryOpen(true); }}
        onRest={() => { closeMenu(true); setAction(null); setManualRest(!sleeping); }} />}
    </div>
  );
  return <>
    <div ref={fallbackSlot} className="nora-mount" />
    {!suspended && createPortal(mascot, portalHost)}
    {diaryOpen && !suspended && <NoraNotebook history={history} onExplore={exploreFact ? draft => { setDiaryOpen(false); exploreFact(draft); } : undefined} onClose={closeDiary} onNavigate={() => setDiaryOpen(false)} />}
    {import.meta.env.DEV && preview && <NoraPreview pose={previewPose} state={motion?.behaviour ?? state} animation={pose}
      showPose={(next) => { setPreviewFrame(undefined); setFrameSample(''); setPreviewPose(next); }} play={(kind) => {
        setPreviewFrame(undefined);
        setPreviewPose(null);
        setTrip({ kind, scope });
      }}>
      <output>Розташування · {placement}</output>
      <output>Попередня анімація · {previewTransition.previous ? previewStates[previewTransition.previous] : '—'}</output>
      <output>Причина · {suspended ? 'відкритий перегляд' : previewPose ? 'ручний перегляд' :
        menu ? 'меню' : searching ? 'пошук' : currentAction ? 'взаємодія' : motion ? 'прогулянка' :
        rest || sleeping ? 'відпочинок' : 'очікування'}</output>
      {motion && <output>Ціль · {Math.round(motion.position.x)}, {Math.round(motion.position.y)}</output>}
      <label>Кадр <input type="number" min={1} max={8} value={previewFrame === undefined ? '' : previewFrame + 1}
        onChange={(event) => setPreviewFrame(event.target.value ? Number(event.target.value) - 1 : undefined)} /></label>
      <button type="button" onClick={() => {
        const track = rootRef.current?.querySelector<HTMLElement>('.nora-frame-track');
        const sprite = track?.closest<HTMLElement>('.nora-sprite');
        if (!track) return;
        const clock = Number(track.getAnimations()[0]?.currentTime ?? 0);
        const duration = Number(track.dataset.duration);
        const frames = Number(track.dataset.frames);
        const index = previewFrame ?? (duration ? noraFrameAt(clock, frames, duration, track.dataset.loop === 'true') : 0);
        setFrameSample(`Кадр ${Math.min(index + 1, frames)} з ${frames} · ${sprite?.dataset.loading ? 'завантаження' : 'готово'}`);
      }}>Перевірити кадр</button>
      {frameSample && <output>{frameSample}</output>}
      <label><input type="checkbox" checked={debugGeometry} onChange={(event) => setDebugGeometry(event.target.checked)} /> Межі розташування</label>
      {debugGeometry && <output>{geometry}</output>}
      <button type="button" onClick={() => petRef.current?.click()}>Меню маскота</button>
      <label><input type="checkbox" checked={debugBlocked} onChange={(event) => setDebugBlocked(event.target.checked)} /> Імітувати відкритий перегляд</label>
      <label>Сезонний вигляд <select value={previewAppearance ?? ''} onChange={(event) =>
        setPreviewAppearance(event.target.value as AppearancePreference || null)}>
        <option value="">Налаштування сайту</option>
        {appearanceOptions.map((option) => <option key={option} value={option}>{appearanceLabel(option)}</option>)}
      </select></label>
      <label>Імітувати дату <input type="date" value={previewDate} onChange={(event) => setPreviewDate(event.target.value)} /></label>
      <label><input type="checkbox" checked={previewLeft} onChange={(event) => setPreviewLeft(event.target.checked)} /> Дзеркальний вигляд</label>
      <label><input type="checkbox" checked={previewStatic} onChange={(event) => setPreviewStatic(event.target.checked)} /> Зменшений рух</label>
    </NoraPreview>}
  </>;
}

const previewNames: Record<NoraAnimation, string> = {
  idle: 'Очікування', happy: 'Радість', digging: 'Пошук', found: 'Результат',
  walking: 'Ходьба', running: 'Біг', 'falling-asleep': 'Засинання', sleeping: 'Сон',
  waking: 'Пробудження', curious: 'Цікавість', peeking: 'Виглядання', turning: 'Поворот'
};
const previewStates: Record<NoraPose | MotionStep['behaviour'], string> = {
  ...previewNames, empty: 'Порожні результати', error: 'Помилка пошуку',
  exploring: 'Огляд', investigating: 'Дослідження', returning: 'Повернення'
};

function NoraPreview({ pose, state, animation, showPose, play, children }: {
  pose: NoraAnimation | null;
  state: NoraPose | MotionStep['behaviour'];
  animation: NoraPose;
  showPose: (pose: NoraAnimation | null) => void;
  play: (kind: TripKind) => void;
  children: React.ReactNode;
}) {
  const [missing, setMissing] = useState<NoraAnimation[]>([]);
  const restTimers = useRef<number[]>([]);
  const stopRest = () => {
    restTimers.current.forEach((timer) => window.clearTimeout(timer));
    restTimers.current = [];
  };

  useEffect(() => {
    let active = true;
    void Promise.all(noraAnimationNames.map(async (name) => ({ name, ready: await loadNoraAnimation(name) })))
      .then((results) => { if (active) setMissing(results.filter((result) => !result.ready).map((result) => result.name)); });
    return () => { active = false; stopRest(); };
  }, []);

  function previewRest() {
    stopRest();
    showPose('falling-asleep');
    const sleepAt = noraDuration('falling-asleep');
    const wakeAt = sleepAt + noraDuration('sleeping');
    restTimers.current = [
      window.setTimeout(() => showPose('sleeping'), sleepAt),
      window.setTimeout(() => showPose('waking'), wakeAt),
      window.setTimeout(() => showPose(null), wakeAt + noraDuration('waking'))
    ];
  }

  return <aside className="nora-preview" aria-label="Попередній перегляд маскота">
    <label>Анімація маскота <select value={pose ?? ''} onChange={(event) => {
      stopRest();
      showPose(event.target.value as NoraAnimation || null);
    }}>
      <option value="">Поведінка сторінки</option>
      {noraAnimationNames.map((name) => <option key={name} value={name}>{previewNames[name]}</option>)}
    </select></label>
    <output>Стан: {previewStates[state]} · Анімація: {previewStates[animation]}</output>
    {missing.length > 0 && <p>Відсутні файли: {missing.map((name) => previewNames[name]).join(', ')}</p>}
    <div>
      <button type="button" onClick={() => { stopRest(); play('explore'); }}>Прогулянка</button>
      <button type="button" onClick={() => { stopRest(); play('play'); }}>Біг і повернення</button>
      <button type="button" onClick={() => { stopRest(); showPose('peeking'); }}>Поза виглядання</button>
      <button type="button" onClick={() => { stopRest(); showPose('idle'); }}>Додому</button>
      <button type="button" onClick={previewRest}>Сон і пробудження</button>
    </div>
    {children}
  </aside>;
}


