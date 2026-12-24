import type { ChartController } from '../../chart/controller';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { toInputDateTime } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import { quotes } from '../../net/market';
import { dateField, type DateField } from '../../ui/date-field';
import { openDialog, promptDialog } from '../../ui/dialog';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { menuTarget } from '../../ui/contextmenu';
import { replay } from '../replay/service';
import { accountFor, failed, seen } from './actions';
import { createExits, type ExitsEditor } from './exits';
import { number, select } from './fields';
import { accountName, decimalsOf, errorText, formatQty, money, orderText, priceText } from './format';
import { symbolsOn } from './market';
import { clean, endOf, exitKind, partnerOf, preview, QTY_STEP, QTY_UNITS, roundTo, tidyRequest, unitsFor, type QtyUnit } from './math';
import { options } from './options';
import './paper.css';
import { draftLines, Projection } from './projection';
import { createSecond, type SecondEditor } from './second';
import { paper } from './service';
import type { About, Level, OrderRequest, OrderType, PaperAccount, PaperOrder, Side, Tif, Trail } from './types';

export interface Prefill {
  symbol?: string;
  side?: Side;
  type?: OrderType;
  limit?: number;
  stop?: number;
  qty?: number;
  levels?: Level[];
  /** With a second order, of which one cancels the other */
  oco?: boolean;
}

const TYPES: readonly OrderType[] = ['market', 'limit', 'stop', 'stop_limit', 'trailing'];
/** A week and a month are dates to the server. */
type Valid = Tif | 'week' | 'month';
const TIFS: readonly Valid[] = ['gtc', 'day', 'week', 'month', 'gtd'];

/** Opens the ticket for a new order, or to change one that works. */
export async function openTicket(c: ChartController | null, pre: Prefill = {}, change?: { account: PaperAccount; order: PaperOrder }): Promise<void> {
  const symbol = change?.order.symbol ?? pre.symbol ?? c?.symbol;
  if (!symbol) return;
  let a: PaperAccount | null;
  let about: About;
  try {
    a = change?.account ?? (await accountFor(c));
    if (!a) return;
    about = await paper.about(a, symbol);
  } catch (err) {
    return failed(new Error(t('paper.error.noFacts', { error: errorText(err) })));
  }
  new Ticket(c, a, about, pre, change?.order);
}

class Ticket {
  private side: Side;
  private type: OrderType;
  private tif: Valid;
  private qtyUnit: QtyUnit = 'units';
  private priceUnit: 'price' | 'ticks' = 'price';
  private trailUnit: Trail['unit'];
  private readonly off: Array<() => void> = [];
  private readonly dlg: { close(): void; el: HTMLElement };
  /** The order as lines on the chart; under the sheet of a phone nobody would see them */
  private readonly draft: Projection | null;
  private readonly exits: ExitsEditor;
  private readonly second: SecondEditor | null;
  private readonly limit = number(t('paper.limitPrice'), () => this.update(), 'limit');
  private readonly stop = number(t('paper.stopPrice'), () => this.update(), 'stop');
  private readonly trail = number(t('paper.trail'), () => this.update(), 'trail');
  private readonly qty = number(t('paper.quantity'), () => this.update(), 'qty');
  private readonly valid = select(TIFS.map((value) => ({ value, label: t(`paper.tif.${value}`) })), 'gtc', t('paper.tif'), (x) => {
    this.tif = x;
    this.update();
  });
  private readonly until: DateField;
  private readonly sides: Record<Side, HTMLButtonElement>;
  private readonly rows: Record<'limit' | 'stop' | 'trail' | 'until', HTMLElement>;
  private readonly types = h('div', { class: 'paper-types', role: 'tablist' });
  private readonly info = h('dl', { class: 'paper-info' });
  private readonly error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  private readonly qtyNote = h('span', { class: 'muted paper-qty-note' });
  private readonly submit = h('button', { type: 'submit', class: 'btn primary paper-submit' });
  private readonly tick: number;
  private readonly digits: number;

  constructor(
    private readonly c: ChartController | null,
    private account: PaperAccount,
    private readonly about: About,
    pre: Prefill,
    private readonly order?: PaperOrder,
  ) {
    const from = order ?? pre;
    const { facts } = about;
    this.tick = facts.tick;
    this.digits = decimalsOf(facts.tick);
    this.side = from.side ?? 'buy';
    this.type = from.type ?? 'market';
    this.tif = order?.tif ?? 'gtc';
    this.valid.value = this.tif;
    this.trailUnit = order?.trail?.unit ?? 'ticks';
    const last = this.last();
    this.limit.value = this.show(from.limit ?? last);
    this.stop.value = this.show(from.stop ?? last);
    this.trail.value = String(order?.trail?.value ?? 50);
    this.qty.value = String(from.qty ?? options.qty(facts.class));
    const now = Math.floor(this.present());
    this.until = dateField(toInputDateTime(order?.expiresAt || now + 7 * 86_400), { time: true, today: toInputDateTime(now), ahead: true });
    this.until.input.setAttribute('aria-label', t('paper.tif.gtd'));
    this.until.input.dataset.field = 'until';
    for (const ev of ['input', 'change']) this.until.input.addEventListener(ev, () => this.update());
    this.exits = createExits({ levels: (order ? order.levels : pre.levels) ?? [], currency: account.currency, base: () => ({ side: this.side, entry: this.entry(), facts }), qty: () => this.units() || 1, onChange: () => this.update() });
    this.second = order ? null : createSecond({ on: Boolean(pre.oco), symbol: about.symbol, facts, digits: this.digits, last: () => this.last(), onChange: () => this.update() });
    this.sides = { sell: this.sideButton('sell'), buy: this.sideButton('buy') };
    this.rows = {
      limit: this.row('paper.limitPrice', this.limit, this.unitSelect()),
      stop: this.row('paper.stopPrice', this.stop, this.unitSelect()),
      trail: this.row(
        'paper.trail',
        this.trail,
        select((['price', 'ticks', 'percent'] as const).map((u) => ({ value: u, label: t(`paper.unit.${u}`) })), this.trailUnit, t('paper.trail'), (u) => {
          this.trailUnit = u;
          this.update();
        }),
      ),
      until: this.row('paper.tif.gtd', this.until.el),
    };
    const form = this.build();
    this.dlg = openDialog({
      title: `${t(order ? 'paper.order.modify' : 'paper.order.new').replace('…', '')} · ${shortSymbol(about.symbol)}`,
      className: 'paper-ticket',
      clear: true,
      headActions: order ? null : this.presetButton(),
      body: form,
      onClose: () => this.off.forEach((f) => f()),
    });
    const ground = this.dlg.el.parentElement;
    const { symbol } = about;
    this.draft = c && ground && !isPhone() && symbolsOn(c).includes(symbol) ? new Projection(c, symbol, ground, (key, price) => this.pull(key, price)) : null;
    this.off.push(
      () => this.draft?.destroy(),
      paper.events.on('changed', () => {
        this.account = paper.get(this.account.id) ?? this.account;
        this.update();
      }),
      replay.events.on('time', () => this.update()),
    );
    if (account.kind === 'paper') this.off.push(quotes.subscribe([about.symbol], () => this.update()));
    this.setType(this.type);
    (this.type === 'market' ? this.qty : this.type === 'limit' ? this.limit : this.stop).select();
  }

  /** The present of the account: in a replay that of its clock */
  private present = (): number => this.account.clock || Date.now() / 1000;
  /** The end that was typed; a day without a time is over at its end. */
  private end(): number {
    const typed = this.until.value();
    return typed ? (parseDateTime(typed.includes('T') ? typed : `${typed}T23:59`, 'local') ?? 0) : 0;
  }
  private last = (): number => paper.price(this.account, this.about.symbol) ?? this.about.price;
  private show = (p: number | undefined): string => (p ? p.toFixed(this.digits) : '');

  private row(label: string, ...parts: Array<Node | null>): HTMLElement {
    return h('div', { class: 'paper-row' }, h('span', { class: 'paper-row-label' }, t(label)), h('span', { class: 'paper-row-field' }, parts));
  }

  private unitSelect(): HTMLElement {
    const label = { price: t('paper.unit.price'), ticks: t('paper.unit.ticksAway') };
    const el = select((['price', 'ticks'] as const).map((value) => ({ value, label: label[value] })), 'price', t('paper.unit.price'), (u) => {
      const now = { limit: this.price(this.limit), stop: this.price(this.stop) };
      this.priceUnit = u;
      for (const x of this.unitFields) x.value = u;
      for (const k of ['limit', 'stop'] as const) this.setPrice(k, now[k]);
      this.update();
    });
    this.unitFields.push(el);
    return el;
  }
  /** Both price fields use the same unit. */
  private readonly unitFields: HTMLSelectElement[] = [];

  private setPrice(k: 'limit' | 'stop', price: number): void {
    this[k].value = this.priceUnit === 'price' ? this.show(price) : String(Math.round((price - this.last()) / this.tick));
  }

  /** A line of the order was pulled to a price: its field follows. */
  private pull(key: string, price: number): void {
    if (key === 'limit' || key === 'stop') {
      this.setPrice(key, price);
      return this.update();
    }
    const kind = key.startsWith('tp') ? 'tp' : 'sl';
    // On the other side of the entry it would be none.
    if (exitKind(this.side, this.entry(), price) === kind) this.exits.set(Number(key.slice(2)), kind, price);
  }

  private price(f: HTMLInputElement): number {
    const v = f.valueAsNumber;
    if (!Number.isFinite(v)) return 0;
    return this.priceUnit === 'price' ? v : roundTo(this.last() + v * this.tick, this.tick);
  }

  /** The price the order is expected to fill at. */
  private entry(): number {
    if (this.type === 'limit' || this.type === 'stop_limit') return this.price(this.limit) || this.last();
    if (this.type === 'stop') return this.price(this.stop) || this.last();
    return this.last();
  }

  private units(): number {
    const { facts } = this.about;
    const v = this.qty.valueAsNumber;
    if (!(v > 0)) return 0;
    if (this.qtyUnit === 'units') return v;
    const stop = this.exits?.stopPrice();
    return unitsFor(this.qtyUnit, v, { entry: this.entry(), stop, equity: paper.figures(this.account).equity, facts });
  }

  private sideButton(side: Side): HTMLButtonElement {
    return h(
      'button',
      {
        type: 'button',
        class: `paper-side ${side}`,
        data: { side },
        disabled: Boolean(this.order),
        on: {
          click: () => {
            this.side = side;
            this.exits.refresh();
            this.update();
          },
        },
      },
      h('span', null, t(`paper.${side}`)),
      h('b', null),
    );
  }

  private setType(type: OrderType): void {
    this.type = type;
    for (const b of this.types.children) {
      const on = (b as HTMLElement).dataset.type === type;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.update();
  }

  private build(): HTMLElement {
    const { currency } = this.account;
    const changeable = (x: OrderType): boolean => !this.order || x === this.order.type;
    this.types.append(
      ...TYPES.filter(changeable).map((type) => h('button', { type: 'button', class: 'segment-text', role: 'tab', data: { type }, on: { click: () => this.setType(type) } }, t(`paper.type.${type}`))),
    );
    const step = QTY_STEP[this.about.facts.class];
    const bump = (n: number): void => {
      const by = this.qtyUnit === 'units' ? Math.max(step, 10 ** Math.floor(Math.log10(Math.max(this.qty.valueAsNumber || step, step)))) : 1;
      this.qty.value = String(clean(Math.max(step, (this.qty.valueAsNumber || 0) + n * by)));
      this.update();
    };
    const qtyUnit = select(
      QTY_UNITS.map((value) => ({ value, label: t(`paper.qty.${value}`, { currency }) })),
      'units',
      t('paper.quantity'),
      (u) => {
        const now = this.units();
        this.qtyUnit = u;
        const value = now * this.entry() * this.about.facts.point * this.about.facts.rate;
        const { equity } = paper.figures(this.account);
        this.qty.value = String({ units: now || step, value: clean(value, 2), equity: clean((value / equity) * 100, 2), riskPct: 1, riskMoney: clean(equity / 100, 2) }[u]);
        this.update();
      },
    );
    const badge = h('div', { class: 'paper-badge' }, h('span', null, t('paper.title')), h('span', { class: 'muted' }, accountName(this.account)));
    const delay = this.c?.symbol === this.about.symbol ? this.c.info?.delay : undefined;
    const late = delay === 'unknown' ? t('paper.delayUnknown') : typeof delay === 'number' && delay > 0 ? t('paper.delayNote', { n: delay }) : '';
    const note =
      this.account.kind === 'replay'
        ? t('paper.replayNote')
        : [t('paper.lastNote'), late, this.about.open ? '' : t('paper.closedNote')].filter(Boolean).join(' ');
    const exits = this.order?.role ? null : h('div', { class: 'paper-block' }, h('div', { class: 'form-group' }, t('paper.exits')), this.exits.el);
    const el = h(
      'form',
      {
        class: 'dialog-form',
        noValidate: true,
        on: {
          submit: (ev) => {
            ev.preventDefault();
            void this.send();
          },
        },
      },
      h(
        'div',
        { class: 'dialog-body' },
        badge,
        h('div', { class: 'paper-sides' }, this.sides.sell, this.sides.buy),
        h('div', { class: 'muted paper-note' }, note),
        this.types,
        this.rows.stop,
        this.rows.limit,
        this.rows.trail,
        this.row(
          'paper.quantity',
          h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': '−', on: { click: () => bump(-1) } }, icon('minus')),
          this.qty,
          h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': '+', on: { click: () => bump(1) } }, icon('plus')),
          qtyUnit,
        ),
        this.qtyNote,
        exits,
        this.pairNote(),
        this.second?.el ?? null,
        this.row('paper.tif', this.valid),
        this.rows.until,
        this.info,
        this.error,
      ),
      h('div', { class: 'dialog-foot' }, this.submit),
    );
    this.off.push(menuTarget(el, () => ({ target: 'paper.account', data: { id: this.account.id }, title: accountName(this.account) })));
    return el;
  }

  /** What a changed order is a pair with */
  private pairNote(): HTMLElement | null {
    const other = this.order && partnerOf(this.account, this.order);
    return other ? h('div', { class: 'muted paper-note' }, t('paper.oco.with', { order: orderText(this.account, other, false) })) : null;
  }

  private request(): OrderRequest {
    const r = this.first();
    const oco = this.paired() ? this.second?.order(r, this.entry()) : null;
    return oco ? { ...r, oco } : r;
  }

  /** An order at the market has nothing to wait for. */
  private readonly paired = (): boolean => this.second !== null && this.type !== 'market';

  private first(): OrderRequest {
    const now = this.present();
    const until = this.tif === 'week' || this.tif === 'month' ? endOf(this.tif, now) : this.end();
    return tidyRequest({
      symbol: this.about.symbol,
      side: this.side,
      type: this.type,
      qty: this.units(),
      limit: this.price(this.limit),
      stop: this.price(this.stop),
      trail: { value: this.trail.valueAsNumber, unit: this.trailUnit },
      tif: this.tif === 'week' || this.tif === 'month' ? 'gtd' : this.tif,
      expiresAt: until,
      levels: this.exits.levels(),
    });
  }

  private problem(r: OrderRequest): string {
    if ((r.type === 'limit' || r.type === 'stop_limit') && !((r.limit ?? 0) > 0)) return t('paper.error.price');
    if ((r.type === 'stop' || r.type === 'stop_limit') && !((r.stop ?? 0) > 0)) return t('paper.error.price');
    if (r.type === 'trailing' && !((r.trail?.value ?? 0) > 0)) return t('paper.error.price');
    if (r.oco && !((r.oco.limit ?? r.oco.stop ?? 0) > 0)) return t('paper.error.price');
    if (r.oco && !(r.oco.qty > 0)) return t('paper.error.qty');
    if (!(r.qty > 0)) return t(this.qtyUnit.startsWith('risk') && !this.exits.stopPrice() ? 'paper.qty.needsStop' : 'paper.error.qty');
    if (r.tif === 'gtd' && !((r.expiresAt ?? 0) > this.present())) return t('paper.error.date');
    if ((r.levels ?? []).reduce((s, l) => s + l.percent, 0) > 100.001) return t('paper.error.share');
    return '';
  }

  /** Everything that follows from the fields and the price. */
  private update(): void {
    const last = this.last();
    for (const side of ['buy', 'sell'] as const) {
      const b = this.sides[side];
      b.classList.toggle('active', side === this.side);
      b.setAttribute('aria-pressed', String(side === this.side));
      setText(b.lastElementChild as HTMLElement, priceText(this.about.facts, last));
    }
    const has = (...x: OrderType[]): boolean => x.includes(this.type);
    this.rows.limit.hidden = !has('limit', 'stop_limit');
    this.rows.stop.hidden = !has('stop', 'stop_limit');
    this.rows.trail.hidden = !has('trailing');
    this.rows.until.hidden = this.tif !== 'gtd';
    this.exits.live();
    if (this.second) {
      this.second.el.hidden = !this.paired();
      this.second.live(this.first(), this.entry());
    }
    const r = this.request();
    this.draft?.draw(draftLines(r, this.about.facts, this.entry(), this.account.currency));
    setText(this.qtyNote, this.qtyUnit === 'units' ? '' : r.qty > 0 ? t('paper.qty.is', { n: formatQty(r.qty) }) : this.problem(r));
    this.qtyNote.hidden = this.qtyUnit === 'units';
    const { currency } = this.account;
    const p = preview(this.account, this.about.facts, { symbol: r.symbol, side: r.side, qty: r.qty, entry: this.entry(), levels: r.levels });
    const { available } = paper.figures(this.account);
    const short = p.margin > available;
    const line = (key: string, value: string, cls = ''): HTMLElement[] => [h('dt', null, t(`paper.info.${key}`)), h('dd', { class: cls, data: { info: key } }, value)];
    this.info.replaceChildren(
      ...line('value', money(p.notional, currency)),
      ...line('margin', money(p.margin, currency), short ? 'down' : ''),
      ...line('available', money(available, currency)),
      ...line('fee', money(p.fee, currency)),
      ...line('tick', money(p.tickValue, currency)),
      ...(p.risk === null ? [] : line('risk', money(p.risk, currency), 'down')),
      ...(p.reward === null ? [] : line('reward', money(p.reward, currency), 'up')),
      ...(p.ratio === null ? [] : line('ratio', p.ratio.toFixed(2))),
      ...(short ? [h('dd', { class: 'wide down' }, t('paper.info.noMoney'))] : []),
    );
    this.submit.className = `btn paper-submit ${r.side}`;
    setText(this.submit, this.order ? t('paper.modify.apply') : r.oco ? t('paper.oco.place') : orderText({ ...this.account, facts: { [r.symbol]: this.about.facts } }, r));
  }

  private async send(): Promise<void> {
    const r = this.request();
    const problem = this.problem(r);
    const say = (text: string): void => {
      setText(this.error, text);
      this.error.hidden = !text;
    };
    say(problem);
    if (problem) return;
    this.submit.disabled = true;
    try {
      if (this.order) {
        const o = this.order;
        const change = { qty: r.qty === o.qty ? undefined : r.qty, limit: r.limit, stop: r.type === 'trailing' ? undefined : r.stop, trail: r.trail, tif: r.tif, expiresAt: r.expiresAt, ...(o.role ? {} : { levels: r.levels ?? [] }) };
        await paper.modify(this.account, o.id, change);
        this.dlg.close();
        return;
      }
      const done = await paper.place(this.account, r);
      seen();
      // A refused order stays in the form, to be put right.
      if (done?.status === 'rejected') {
        say(errorText(new Error(done.reason ?? '')));
        return;
      }
      if (this.qtyUnit === 'units') options.setQty(this.about.facts.class, r.qty);
      this.dlg.close();
    } catch (err) {
      say(errorText(err));
    } finally {
      this.submit.disabled = false;
    }
  }

  // --- Presets --------------------------------------------------------------------

  private presetButton(): HTMLElement {
    const b = h('button', { type: 'button', class: 'icon-btn', tip: t('paper.preset'), data: { open: 'presets' }, on: { click: () => this.presets(b) } }, icon('template'));
    return b;
  }

  private presets(anchor: HTMLElement): void {
    const list = options.presets();
    openMenu(
      anchor,
      [
        ...(list.length === 0
          ? [{ header: t('paper.preset.none') }]
          : list.map((p, i) => ({
              label: p.name,
              run: () => this.apply(i),
              actions: [{ icon: 'trash', title: t('common.delete'), danger: true, run: () => options.setPresets(options.presets().filter((_, k) => k !== i)) }],
            }))),
        'separator',
        { label: 'paper.preset.save', icon: 'save', id: 'preset.save', run: () => void this.savePreset() },
      ],
      { align: 'end', sheet: true, title: t('paper.preset') },
    );
  }

  private apply(i: number): void {
    const p = options.presets()[i];
    if (!p) return;
    this.tif = p.tif ?? 'gtc';
    this.valid.value = this.tif;
    const units = this.qty.parentElement?.querySelector('select');
    this.qtyUnit = p.qtyUnit;
    if (units) units.value = p.qtyUnit;
    this.qty.value = String(p.qty);
    this.exits.apply(p.exitUnit, p.tp, p.sl, p.levels);
    this.setType(p.type);
  }

  private async savePreset(): Promise<void> {
    const name = await promptDialog({ title: t('paper.preset.save').replace('…', ''), label: t('paper.preset.name') });
    if (!name) return;
    const x = this.exits.distances();
    const next = { name, type: this.type, qtyUnit: this.qtyUnit, qty: this.qty.valueAsNumber || 1, tif: this.tif === 'gtd' ? ('gtc' as const) : this.tif, exitUnit: x.unit, tp: x.tp, sl: x.sl, ...(x.levels && { levels: x.levels }) };
    options.setPresets([...options.presets().filter((p) => p.name !== name), next]);
  }
}
