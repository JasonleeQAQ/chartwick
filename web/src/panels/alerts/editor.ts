import type { ChartController } from '../../chart/controller';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatLocal, intervalSeconds, toInputDateTime } from '../../core/time';
import { INTERVAL_GROUPS } from '../../core/time-input';
import { CHART } from '../../features/news/flow';
import { flows } from '../../features/news/flows';
import { catalog } from '../../indicators/catalog';
import { digitsOf, roundAsShown } from '../../indicators/legend-values';
import { indicatorsOf } from '../../indicators/manager';
import { getSymbolInfo } from '../../net/api';
import { quotes } from '../../net/market';
import type { AlertCondition, AlertDrawing, AlertEvent, AlertItem, AlertOperand, AlertTrigger, IndicatorInfo } from '../../net/types';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import './alerts.css';
import { againField } from './again';
import { companyCondition, companyOf, hasCompany, isCompany } from './company';
import { CompanyBook } from './company-facts';
import { conditionRows } from './condition';
import { check, field, numberField, plain, select, textField } from './controls';
import { complete, draftOf, EXPIRY_CHOICES, inputOf, isAlone, MOST_CONDITIONS, ofScript, problemOf, scriptOf, settle, showsTf, standsAlone, type Draft } from './draft';
import { twoSided } from './drawings';
import { eventOf, flowNameOf, freshEvent, ofScreen, sayRefused } from './event';
import { FactsBook, isFacts } from './facts';
import { isPrint, printInputs, printOperand, printOptions, usual, type PrintFigure } from './footprint';
import { alertSummary, isMoving, momentOf, planOf, targetName } from './format';
import { isLevel } from './level-text';
import { LineFields } from './line-field';
import { messageField } from './message-field';
import { madeNotice } from './made';
import { notifyFields } from './notify-fields';
import { alertPrefs } from './prefs';
import { presetOf, withPreset } from './preset';
import type { PresetHost } from './preset-commands';
import { presetField } from './preset-field';
import { presets } from './presets';
import { screenNames } from './screen-names';
import { LevelBook } from './profile-level';
import { watchlists } from '../watchlist/service';
import { alerts } from './service';
import { sourceGroups } from './sources';

/** What a new alert starts with: where it was asked for. */
export interface AlertDraft {
  symbol?: string;
  price?: number;
  /** Watch this plot of an indicator on the chart instead of the price */
  indicator?: { key: string; plot?: number; value?: number };
  drawing?: AlertDrawing;
  /** Wait for this time, Unix seconds */
  time?: number;
  /** A level of a profile, see level-text */
  level?: AlertOperand;
  /** Something of the volume footprint */
  print?: PrintFigure;
  /** Id of a watchlist: one alert for all its symbols */
  watchlist?: string;
  /** Wait for something that is told */
  event?: AlertEvent;
  /** Watch a figure of the company, or its reports */
  company?: Pick<AlertOperand, 'type' | 'figure'>;
}

/** Begins the choices of saved news flows among those of watchlists */
const OF_FLOW = 'flow:';

const TRIGGERS: AlertTrigger[] = ['once', 'once_per_bar', 'once_per_bar_close', 'once_per_minute', 'every'];

function firstCondition(c: ChartController | null, d: AlertDraft, price: number): AlertCondition {
  const value = (v: number): AlertOperand => ({ type: 'value', value: v });
  if (d.event) return { left: { type: 'event', event: { ...freshEvent(d.event.kind), ...d.event } }, op: 'happens' };
  if (d.company) return companyCondition(d.company);
  if (d.time !== undefined) return settle({ left: { type: 'time' }, op: 'reaches', right: { type: 'time', at: d.time } }, price);
  if (d.drawing?.shape === 'time') return settle({ left: { type: 'time' }, op: 'reaches', right: { type: 'drawing', drawing: d.drawing } }, price);
  if (d.drawing) return settle({ left: { type: 'price' }, op: twoSided(d.drawing) ? 'entering' : 'crossing', right: { type: 'drawing', drawing: d.drawing } }, price);
  if (d.level) return settle({ left: { type: 'price' }, op: 'crossing', right: d.level }, price);
  if (d.print) {
    const o = printOperand(d.print, { ...printOptions(c), ...(/^(poc|vah|val)$/.test(d.print) ? { back: 1 } : {}) });
    return /^(poc|vah|val)$/.test(d.print) ? { left: { type: 'price' }, op: 'crossing', right: o } : { left: o, op: 'crossing_up' };
  }
  if (d.watchlist) return { left: { type: 'price' }, op: 'moving_up_pct', right: value(3), bars: 1 };
  const m = indicatorsOf(c);
  const inst = d.indicator && m?.get(d.indicator.key);
  if (d.indicator && inst) {
    const result = m?.result(d.indicator.key);
    const plot = result?.plots.find((p) => p.index === d.indicator?.plot);
    const left: AlertOperand = { type: 'plot', ...scriptOf({ indicatorId: inst.id, inputs: inst.inputs, strategy: inst.strategy }), ...(plot ? { plot: plot.index, plotTitle: plot.title } : {}) };
    return { left, op: 'crossing', ...(d.indicator.value === undefined ? {} : { right: value(roundAsShown(d.indicator.value, digitsOf(c!, plot?.precision ?? result?.precision))) }) };
  }
  return { left: { type: 'price' }, op: 'crossing', right: value(price) };
}

/** Creates an alert, or edits one. */
export function openAlertEditor(c: ChartController | null, from: AlertDraft = {}, edit?: AlertItem): void {
  const now = (): number => Math.floor(Date.now() / 1000);
  const symbol = edit?.symbol ?? from.symbol ?? c?.symbol ?? '';
  const known = (s: string): number | undefined => (s === c?.symbol ? c?.lastClose ?? quotes.get(s)?.last : quotes.get(s)?.last);
  const round = (p: number, of = symbol): number => (of === c?.symbol && c ? c.roundToTick(p) : p);
  const next = alertPrefs.next();
  let d: Draft = edit
    ? draftOf(edit)
    : {
        symbol,
        watchlist: from.watchlist ?? '',
        tf: from.watchlist ? '1D' : (c?.tf ?? '1D'),
        session: '',
        adj: (!from.watchlist && symbol === c?.symbol && c.adj) || '',
        conditions: [firstCondition(c, from, round(from.price ?? known(symbol) ?? 0))],
        trigger: from.event || from.company?.type === 'report' ? 'every' : next.trigger,
        cooldown: 60,
        expiresAt: next.expires > 0 ? now() + next.expires : 0,
        name: '',
        message: '',
        notify: next.notify,
      };
  d.tf ||= c?.tf ?? '1D';
  let expiry = edit ? (d.expiresAt ? 'at' : '') : (EXPIRY_CHOICES.find((x) => x.seconds === next.expires)?.id ?? '');
  let sessions: string[] = [];
  /** The one the symbol has when none is asked for */
  let ownSession = '';
  let infos: readonly IndicatorInfo[] = catalog.users();
  // Sources stay in the lists after another was tried: a drawing could not be found again.
  const used = d.conditions.flatMap((x) => [x.left, x.right, x.right2]).filter((o) => o !== undefined);

  /** Id of the preset it was made from last */
  let chosen = '';
  const wear = (id: string, asked: boolean): boolean => {
    const p = presets.get(id)?.data;
    if (!p) return false;
    chosen = id;
    d = withPreset(d, p, price(), asked);
    for (const x of d.conditions) for (const o of [x.left, x.right, x.right2]) if (o && ofScript(o)) used.push(o);
    const choice = EXPIRY_CHOICES.find((x) => x.seconds === p.expires);
    if (choice || p.expires === 0) {
      expiry = choice?.id ?? '';
      d.expiresAt = choice ? now() + choice.seconds : 0;
    }
    return true;
  };

  const body = h('div', { class: 'dialog-body alert-form' });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const say = (text: string): void => {
    error.textContent = text;
    error.hidden = !text;
    if (text) error.scrollIntoView({ block: 'nearest' });
  };
  const book = new FactsBook(c, () => draw());
  const levels = new LevelBook(() => draw());
  const company = new CompanyBook(() => draw());
  /** Whose bars the scripts are tried on: a list has none of its own. */
  const sample = (): string => {
    if (!d.watchlist) return d.symbol;
    const list = watchlists.get(d.watchlist);
    return list?.sections.flatMap((s) => s.symbols)[0]?.symbol ?? c?.symbol ?? '';
  };
  const companySample = (): string => (d.watchlist ? (watchlists.symbols(d.watchlist).find(hasCompany) ?? '') : d.symbol);
  const facts = (o: AlertOperand, tf?: string) => book.get(o, sample(), tf || d.tf);
  const price = (): number => round(known(d.symbol) ?? 0, d.symbol);
  /** What to compare with when nothing is known better: a price, or as much volume as its bars have */
  const priceFor = (x: AlertCondition): number => {
    if (!isPrint(x.left)) return price();
    return c && d.symbol === c.symbol && d.tf === c.tf ? usual(printInputs(x.left).figure, c.data.allSourceBars()) : 0;
  };

  const host: PresetHost = {
    chosen: () => chosen,
    apply: (id) => {
      say('');
      if (wear(id, true)) draw();
    },
    save: async (name, id) => {
      const seconds = expiry === 'at' ? undefined : (EXPIRY_CHOICES.find((x) => x.id === expiry)?.seconds ?? 0);
      const order = presets.get(id)?.data.order ?? presets.nextOrder;
      chosen = await presets.put(presetOf(d, name, order, seconds, (of) => catalog.get(of)?.pane === 'separate'), id);
      draw();
    },
  };

  const change = (p: Partial<Draft>, quiet = false): void => {
    d = { ...d, ...p };
    say('');
    if (quiet) summary();
    else draw();
  };

  /** Another symbol: its prices are other ones, and so are the hours it trades in. */
  const setSymbol = async (to: string): Promise<void> => {
    const now = known(to);
    const conditions = companyOf(d)
      ? d.conditions.map((x) => (x.left.type === 'figure' ? { ...x, right: undefined } : x))
      : now === undefined ? d.conditions : d.conditions.map((x) => (x.left.type === 'price' && (x.right?.type === 'value' || isLevel(x.right)) && !isMoving(x.op) ? settle({ ...x, right: undefined, right2: undefined }, round(now, to)) : x));
    change({ symbol: to, session: '', adj: (to === c?.symbol && c.adj) || '', conditions });
    await loadSessions();
    draw();
  };

  // --- Parts of the form --------------------------------------------------------

  const target = (): HTMLElement => {
    const lists = [...watchlists.all(), ...watchlists.flagged()].map((w) => ({ value: w.id, label: w.name }));
    const event = eventOf(d);
    // The server cannot follow the symbol of a chart.
    const named = flows.list().filter((f) => f.data.flow.symbol !== CHART || f.id === event?.flow).map((f) => ({ value: `${OF_FLOW}${f.id}`, label: f.data.name }));
    if (event?.flow && !named.some((x) => x.value === `${OF_FLOW}${event.flow}`)) named.push({ value: `${OF_FLOW}${event.flow}`, label: flowNameOf(d) ?? '' });
    if (ofScreen(event)) {
      const own = screenNames.list().map((x) => ({ value: x.id, label: x.name }));
      if (!own.some((x) => x.value === event?.flow)) own.unshift({ value: event?.flow ?? '', label: event?.flow ? (flowNameOf(d) ?? '') : t('common.none') });
      return field(t('alert.f.for'), select('target', t('alert.event.screens'), plain(own), event?.flow ?? '', (flow) => event && change({ conditions: [{ left: { type: 'event', event: { ...event, flow: flow || undefined } }, op: 'happens' }], watchlist: '' })));
    }
    const kind = select(
      'target',
      t('alert.f.for'),
      [
        { label: '', items: [{ value: '', label: t('alert.f.symbol') }] },
        { label: t('alert.f.list'), items: momentOf(d) === null ? lists : [] },
        { label: t('news.flows'), items: event?.kind === 'story' ? named : [] },
      ].filter((g) => g.items.length > 0),
      event?.flow ? `${OF_FLOW}${event.flow}` : d.watchlist,
      (v) => {
        const flow = v.startsWith(OF_FLOW) ? v.slice(OF_FLOW.length) : undefined;
        const conditions: AlertCondition[] = event ? [{ left: { type: 'event', event: { ...event, flow } }, op: 'happens' }] : d.conditions;
        change({ conditions, watchlist: flow ? '' : v, symbol: d.symbol || (c?.symbol ?? '') });
      },
    );
    if (event?.flow) return field(t('alert.f.for'), kind);
    if (d.watchlist) {
      const n = new Set(watchlists.get(d.watchlist)?.sections.flatMap((s) => s.symbols.map((x) => x.symbol)) ?? []).size;
      return field(t('alert.f.for'), kind, h('span', { class: 'muted' }, t('alert.f.listCount', { n })));
    }
    const input = textField('symbol', t('alert.f.symbol'), d.symbol, (v) => change({ symbol: v }, true));
    // What a script offers may differ from symbol to symbol, so it is asked again once the symbol is whole.
    input.addEventListener('change', () => void setSymbol(input.value.trim()));
    const find = h(
      'button',
      {
        type: 'button',
        class: 'icon-btn',
        tip: t('app.symbol').replace('…', ''),
        data: { f: 'find' },
        on: { click: () => commands.run('symbol.search', { onPick: (s: string) => void setSymbol(s) }) },
      },
      icon('search'),
    );
    return field(t('alert.f.for'), kind, input, find);
  };

  const interval = (): HTMLElement | null => {
    const tf = showsTf(d)
      ? select('tf', t('alert.f.tf'), [...INTERVAL_GROUPS.map((g) => ({ label: t(g.title), items: g.items.map((v) => ({ value: v, label: v })) })), ...(INTERVAL_GROUPS.some((g) => g.items.includes(d.tf)) ? [] : plain([{ value: d.tf, label: d.tf }]))], d.tf, (v) => change({ tf: v }))
      : null;
    const session =
      !d.watchlist && momentOf(d) === null && eventOf(d) === null && !companyOf(d) && sessions.length > 1
        ? select('session', t('alert.f.session'), plain(sessions.map((s) => ({ value: s === ownSession ? '' : s, label: t(`alert.session.${s}`) }))), d.session, (v) => change({ session: v }))
        : null;
    return tf || session ? field(t(tf ? 'alert.f.tf' : 'alert.f.session'), tf, session) : null;
  };

  const setCondition = (i: number, x: AlertCondition, quiet?: boolean): void => {
    for (const o of [x.left, x.right, x.right2]) if (o && (o.type === 'drawing' || isLevel(o) || isPrint(o) || ofScript(o))) used.push(o);
    change({ conditions: d.conditions.map((y, k) => (k === i ? x : y)) }, quiet);
  };
  const conditions = (): HTMLElement => {
    const rows = d.conditions.map((x, i) =>
      conditionRows(
        {
          chart: c,
          sources: () => sourceGroups(c, used, infos, d.watchlist ? '' : d.symbol),
          facts,
          levels: (o) => levels.get(o, { symbol: d.symbol, session: d.session, adj: d.adj }),
          price: () => priceFor(x),
          tf: () => d.tf,
          trigger: () => d.trigger,
          count: () => d.conditions.length,
          many: () => d.watchlist !== '',
          company,
          sample: companySample,
          change: (y, quiet) => setCondition(i, y, quiet),
          remove: d.conditions.length > 1 ? () => change({ conditions: d.conditions.filter((_, k) => k !== i) }) : undefined,
        },
        x,
        i,
      ),
    );
    const full = d.conditions.length >= MOST_CONDITIONS || isAlone(d.conditions[0]);
    const add = full
      ? null
      : h(
          'button',
          { type: 'button', class: 'btn sm alert-add', data: { f: 'add' }, on: { click: () => change({ conditions: [...d.conditions, firstCondition(c, {}, price())] }) } },
          icon('plus'),
          t('alert.cond.add'),
        );
    return field(t('alert.f.condition'), rows.flatMap((r, i) => (i > 0 ? [h('div', { class: 'alert-and' }, t('alert.f.and')), r] : [r])), add);
  };

  const line = new LineFields({
    chart: c,
    conditions: () => d.conditions,
    had: edit?.conditions ?? [],
    now,
    barNow: () => {
      const last = c && d.symbol === c.symbol && (!showsTf(d) || d.tf === c.tf) ? c.data.allSourceBars().at(-1)?.time : undefined;
      return last ?? now() - intervalSeconds(d.tf);
    },
    change: (conditions) => change({ conditions }),
  });

  const when = (): HTMLElement | null => {
    if (momentOf(d) !== null) return field(t('alert.f.trigger'), h('span', { class: 'muted' }, t('alert.f.timeOnce')));
    if (standsAlone(d.conditions[0].left)) return field(t('alert.f.trigger'), h('span', { class: 'muted' }, t('alert.f.scriptSays')));
    if (eventOf(d) || companyOf(d)) return field(t('alert.f.trigger'), select('trigger', t('alert.f.trigger'), plain((['once', 'every'] as const).map((v) => ({ value: v, label: t(`alert.event.trigger.${v}`) }))), d.trigger === 'once' ? 'once' : 'every', (v) => change({ trigger: v as AlertTrigger }), 'grow'));
    const pick = select('trigger', t('alert.f.trigger'), plain(TRIGGERS.map((v) => ({ value: v, label: t(`alert.trigger.${v}`) }))), d.trigger, (v) => change({ trigger: v as AlertTrigger }), 'grow');
    const wait =
      d.trigger === 'every'
        ? [h('span', { class: 'muted' }, t('alert.f.cooldown')), numberField('cooldown', t('alert.f.cooldown'), d.cooldown, (v) => change({ cooldown: v || 0 }, true), { min: 0, int: true, cls: 'short' }), h('span', { class: 'muted' }, t('alert.f.seconds'))]
        : null;
    return field(t('alert.f.trigger'), pick, wait);
  };

  /** Its account has another past than the one of the report. */
  const sizes = (): HTMLElement | null =>
    d.conditions[0].left.type === 'order' ? field('', h('span', { class: 'muted', data: { hint: 'sizes' } }, t('alert.f.sizes'))) : null;

  const expires = (): HTMLElement | null => {
    if (momentOf(d) !== null) return null;
    const items = [
      { value: '', label: t('alert.expires.never') },
      ...EXPIRY_CHOICES.map((x) => ({ value: x.id, label: t(`alert.expires.${x.id}`) })),
      { value: 'at', label: t('alert.expires.at') },
    ];
    const pick = select('expires', t('alert.f.expires'), plain(items), expiry, (v) => {
      expiry = v;
      const s = EXPIRY_CHOICES.find((x) => x.id === v)?.seconds;
      change({ expiresAt: s ? now() + s : v === 'at' ? d.expiresAt || now() + 7 * 86400 : 0 });
    });
    if (expiry !== 'at') return field(t('alert.f.expires'), pick, d.expiresAt ? h('span', { class: 'muted' }, formatLocal(d.expiresAt)) : null);
    const at = h('input', { type: 'datetime-local', class: 'field datetime', 'aria-label': t('alert.f.expires'), data: { f: 'expiresAt' } });
    at.value = toInputDateTime(d.expiresAt);
    at.addEventListener('change', () => {
      const ms = Date.parse(at.value);
      if (Number.isFinite(ms)) change({ expiresAt: Math.floor(ms / 1000) }, true);
    });
    return field(t('alert.f.expires'), pick, at);
  };

  // --- Drawing ----------------------------------------------------------------------

  const auto = (): string => `${targetName(d)} ${alertSummary(d)}`;
  const summary = (): void => {
    for (const el of body.querySelectorAll<HTMLInputElement>('[data-f="name"], [data-f="message"]')) el.placeholder = auto();
  };
  const message = messageField({
    value: () => d.message,
    change: (v) => change({ message: v }, true),
    draft: () => d,
    facts: () => {
      const f = d.conditions.map((x) => x.left).find((o) => ofScript(o));
      const got = f && facts(f);
      return got && isFacts(got) ? got : null;
    },
  });
  const notify = notifyFields({ value: () => d.notify, change: (v, quiet) => change({ notify: v }, quiet), message: () => d.message || auto() });

  const draw = (): void => {
    d.conditions = d.conditions.map((x) =>
      complete(
        x,
        (o) => {
          const f = facts(o, x.tf);
          return isFacts(f) ? f : null;
        },
        priceFor(x),
      ),
    ).map((x) => (isCompany(x.left) ? company.fill(x, companySample(), d.watchlist !== '') : x));
    const at = document.activeElement as HTMLElement | null;
    const focus = at && body.contains(at) ? at.dataset.f : undefined;
    // null for what has no text to mark, and for numbers, whose marking cannot be read
    const caret = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at.selectionStart !== null && ([at.selectionStart, at.selectionEnd] as const) : false;
    const top = body.scrollTop;
    body.replaceChildren(
      ...[
        presetField(host),
        target(),
        interval(),
        conditions(),
        ...line.rows(),
        when(),
        againField(d, alerts.quiet?.on === true, (notify) => change({ notify })),
        sizes(),
        expires(),
        field(t('alert.f.name'), textField('name', t('alert.f.name'), d.name, (name) => change({ name }, true), { maxLength: 200 })),
        message.el(),
        notify.el(),
        error,
      ].filter((el) => el !== null),
    );
    summary();
    body.scrollTop = top;
    if (!focus) return;
    const el = body.querySelector<HTMLElement>(`[data-f="${CSS.escape(focus)}"]`);
    // What was pressed may be gone, such as "Extend right": the window has the keyboard then, where Enter is the main button.
    if (!el) body.closest<HTMLElement>('.dialog')?.focus({ preventScroll: true });
    el?.focus({ preventScroll: true });
    if (untouched) markLevel();
    else if (caret && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.setSelectionRange(...caret);
  };

  /** Until a key or the pointer is used the level is marked, to be typed over; what arrives meanwhile draws anew. */
  let untouched = window.matchMedia('(hover: hover)').matches;
  for (const type of ['keydown', 'pointerdown']) body.addEventListener(type, () => (untouched = false), true);
  const markLevel = (): void => {
    const level = body.querySelector<HTMLInputElement>('[data-f="c0.right.value"]');
    level?.focus({ preventScroll: true });
    level?.select();
  };

  const loadSessions = async (): Promise<void> => {
    const of = d.symbol;
    try {
      if (!of) return void (sessions = []); // it is for a watchlist
      const info = (await getSymbolInfo(of)) as { sessions?: string[]; defaultSession?: string };
      if (of === d.symbol) [sessions, ownSession] = [info.sessions ?? [], info.defaultSession ?? ''];
    } catch {
      sessions = [];
    }
  };

  const submit = async (): Promise<void> => {
    const bad = problemOf(d, now(), edit?.status === 'paused', line.over().length > 0);
    if (bad) return say(t(bad));
    ok.disabled = true;
    try {
      const saved = await alerts.save(inputOf(d, edit), edit?.id);
      if (!edit) {
        const { seconds = 0 } = EXPIRY_CHOICES.find((x) => x.id === expiry) ?? {};
        const timed = momentOf(d) !== null; // says nothing about the next one
        alertPrefs.setNext({ trigger: timed || eventOf(d) || companyOf(d) ? next.trigger : d.trigger, expires: timed ? next.expires : seconds, notify: d.notify });
      }
      dlg.close();
      if (!edit) madeNotice(saved);
    } catch (err) {
      say(sayRefused(err as Error));
      ok.disabled = false;
    }
  };

  const ok = h('button', { type: 'submit', class: 'btn primary', tipKeys: 'Mod+Enter', tip: t(edit ? 'common.save' : 'common.create') }, t(edit ? 'common.save' : 'common.create'));
  const foot = edit?.triggerCount ? h('span', { class: 'muted' }, t('alert.meta.fired', { n: edit.triggerCount })) : null;
  const form = h('form', { class: 'dialog-form', noValidate: true }, body, h('div', { class: 'dialog-foot' }, foot, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), ok));
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void submit();
  });
  form.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || !(ev.ctrlKey || ev.metaKey)) return;
    ev.preventDefault();
    void submit();
  });
  if (!edit && presets.standard) wear(presets.standard.id, false);
  line.follow(false);
  draw();
  const title = edit ? t('alert.edit.of', { symbol: targetName(edit) }) : t('alert.new').replace('…', '');
  // The chart is still at another symbol: the price of this one goes in when it is there, unless somebody has typed one.
  const unpriced = !edit && from.price === undefined && known(symbol) === undefined ? d.conditions[0] : undefined;
  const offPrice = unpriced && c?.events.on('bars', () => {
    const at = known(symbol);
    if (at === undefined) return;
    offPrice?.();
    if (d.symbol === symbol && d.conditions[0]?.right?.type === 'value' && d.conditions[0].right.value === 0) change({ conditions: [firstCondition(c, from, round(at)), ...d.conditions.slice(1)] });
  });
  const offFlows = [flows.events.on('changed', () => draw()), screenNames.events.on('changed', () => draw()), presets.events.on('changed', () => draw())];
  const dlg = openDialog({
    title,
    className: 'alert-dialog',
    clear: true,
    body: form,
    onClose: () => {
      offFlows.forEach((f) => f());
      offPrice?.();
      book.close();
      levels.close();
      company.close();
      line.close();
    },
  });
  if (untouched) markLevel();
  void loadSessions().then(() => sessions.length > 1 && draw());
  void catalog.load().then(
    (l) => {
      infos = l;
      draw();
    },
    () => undefined,
  );
}
