import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type ForceLink,
  type ForceX,
  type ForceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import type { Graph, GraphNode, ID } from '../../../../core/types';

type NodeType = GraphNode['type'];

interface SimNode extends SimulationNodeDatum {
  id: ID;
  type: NodeType;
  label: string;
  weight: number;
  r: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  type: string;
  weight: number;
}

interface View {
  k: number;
  tx: number;
  ty: number;
}

interface Point {
  x: number;
  y: number;
}

interface Press {
  start: Point;
  node?: SimNode;
  moved: boolean;
}

interface HueInk {
  fill: string;
  ink: string;
}

interface Size {
  width: number;
  height: number;
}

interface Palette {
  ui: string;
  data: string;
  bg: string;
  ink: string;
  ink2: string;
  ink3: string;
  ruleStrong: string;
  accent: string;
  stripBuff: string;
  stripBlue: string;
  hue: (h: number) => HueInk;
}

const TAU = Math.PI * 2;
const TASK_H = 16;
const PAD = 20;
const MAX_ZOOM = 1.6;
const GRAVITY = 0.06;
const LAYER: Record<NodeType, number> = { area: 0, file: 1, memory: 2, email: 3, customer: 4, agent: 5, task: 6, person: 7 };
const LINK_GAP: Record<string, number> = {
  runs: 16,
  editing: 22,
  became: 26,
  from: 26,
  in: 34,
  for: 40,
  about: 40,
  owns: 44,
  by: 52,
  mentions: 60,
};
const CHARGE: Partial<Record<NodeType, number>> = { area: -340, person: -210, task: -120 };
const COLLIDE_GAP: Partial<Record<NodeType, number>> = { area: 18, person: 14, task: 10 };

function radiusFor(type: NodeType, label: string): number {
  if (type === 'person') return 13;
  if (type === 'agent') return 6;
  if (type === 'customer') return 7;
  if (type === 'email') return 6;
  if (type === 'task') return (taskKey(label).length * 6 + 12) / 2;
  if (type === 'area') return Math.max(22, label.length * 3.4 + 8);
  if (type === 'memory') return 5;
  return 3;
}

function ringExtent(n: SimNode): number {
  return (n.type === 'task' ? TASK_H / 2 + 3 : Math.max(n.r, 5) + 4) + 1;
}

function labelOffset(n: SimNode): number {
  return ringExtent(n) + 7;
}

function dropBelow(n: SimNode): number {
  return n.type === 'person' || n.type === 'task' ? labelOffset(n) + 7 : n.r;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

function boundsForce(size: () => Size) {
  let nodes: SimNode[] = [];
  const force = () => {
    const { width, height } = size();
    if (!width || !height) return;
    const halfW = width / 2 - PAD;
    const halfH = height / 2 - PAD;
    for (const n of nodes) {
      const left = n.r - halfW;
      const right = halfW - n.r;
      const top = n.r - halfH;
      const bottom = halfH - dropBelow(n);
      const x = clamp(n.x ?? 0, left, right);
      const y = clamp(n.y ?? 0, top, bottom);
      n.vx = clamp(x + (n.vx ?? 0), left, right) - x;
      n.vy = clamp(y + (n.vy ?? 0), top, bottom) - y;
      n.x = x;
      n.y = y;
    }
  };
  force.initialize = (next: SimNode[]) => {
    nodes = next;
  };
  return force;
}

function endpoint(value: SimNode | string | number): SimNode | undefined {
  return typeof value === 'object' ? value : undefined;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

function taskKey(label: string): string {
  return label.split(' ')[0] ?? label;
}

function taskTitle(label: string): string {
  const cut = label.indexOf(' ');
  return cut < 0 ? '' : label.slice(cut + 1);
}

function clipText(text: string): string {
  return text.length > 34 ? `${text.slice(0, 33).trimEnd()}…` : text;
}

function shortLabel(node: SimNode): string {
  return clipText(node.type === 'file' ? node.label.slice(node.label.lastIndexOf('/') + 1) : node.label);
}

function firstName(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

function signature(graph: Graph): string {
  const nodes = graph.nodes.map(n => n.id).sort();
  const edges = graph.edges.map(e => `${e.source}>${e.target}:${e.type}`).sort();
  return `${nodes.join('|')}#${edges.join('|')}`;
}

function readPalette(probe: HTMLElement): Palette {
  const read = (value: string) => {
    probe.style.color = value;
    return getComputedStyle(probe).color;
  };
  const family = (value: string) => {
    probe.style.fontFamily = value;
    return getComputedStyle(probe).fontFamily;
  };
  const hues = new Map<number, HueInk>();
  return {
    ui: family('var(--font-ui)'),
    data: family('var(--font-data)'),
    bg: read('var(--sunk)'),
    ink: read('var(--ink)'),
    ink2: read('var(--ink-2)'),
    ink3: read('var(--ink-3)'),
    ruleStrong: read('var(--rule-strong)'),
    accent: read('var(--accent)'),
    stripBuff: read('var(--strip-buff)'),
    stripBlue: read('var(--strip-blue)'),
    hue: h => {
      const known = hues.get(h);
      if (known) return known;
      const pair = {
        fill: read(`light-dark(oklch(0.88 0.06 ${h}), oklch(0.4 0.08 ${h}))`),
        ink: read(`light-dark(oklch(0.32 0.09 ${h}), oklch(0.94 0.04 ${h}))`),
      };
      hues.set(h, pair);
      return pair;
    },
  };
}

function fitView(nodes: SimNode[], width: number, height: number): View {
  if (!nodes.length) return { k: 1, tx: width / 2, ty: height / 2 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x ?? 0);
    maxX = Math.max(maxX, n.x ?? 0);
    minY = Math.min(minY, n.y ?? 0);
    maxY = Math.max(maxY, n.y ?? 0);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  let k = MAX_ZOOM;
  for (const n of nodes) {
    const dx = Math.abs((n.x ?? 0) - cx);
    const dy = (n.y ?? 0) - cy;
    const roomY = height / 2 - PAD - (dy > 0 ? dropBelow(n) : n.r);
    if (dx > 0) k = Math.min(k, (width / 2 - PAD - n.r) / dx);
    if (dy !== 0) k = Math.min(k, roomY / Math.abs(dy));
  }
  const scale = Math.max(0.1, k);
  return { k: scale, tx: width / 2 - cx * scale, ty: height / 2 - cy * scale };
}

function easeView(from: View, to: View): View {
  const t = 0.18;
  return { k: from.k + (to.k - from.k) * t, tx: from.tx + (to.tx - from.tx) * t, ty: from.ty + (to.ty - from.ty) * t };
}

function contains(node: SimNode, dx: number, dy: number): boolean {
  if (node.type === 'task') return Math.abs(dx) <= node.r + 2 && Math.abs(dy) <= TASK_H / 2 + 2;
  return Math.hypot(dx, dy) <= Math.max(node.r + 3, 8);
}

function labelText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, halo: string) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawShape(ctx: CanvasRenderingContext2D, n: SimNode, x: number, y: number, pal: Palette, hue: number | undefined) {
  if (n.type === 'area') {
    ctx.beginPath();
    ctx.arc(x, y, n.r, 0, TAU);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.ink3;
    ctx.stroke();
    ctx.font = `700 11px ${pal.ui}`;
    ctx.fillStyle = pal.ink2;
    ctx.fillText(n.label, x, y);
    return;
  }
  if (n.type === 'person') {
    const tone = pal.hue(hue ?? 250);
    ctx.beginPath();
    ctx.arc(x, y, n.r, 0, TAU);
    ctx.fillStyle = tone.fill;
    ctx.fill();
    ctx.font = `700 10px ${pal.ui}`;
    ctx.fillStyle = tone.ink;
    ctx.fillText(initials(n.label), x, y + 0.5);
    return;
  }
  if (n.type === 'agent') {
    ctx.beginPath();
    ctx.arc(x, y, n.r, 0, TAU);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = hue === undefined ? pal.ink2 : pal.hue(hue).ink;
    ctx.stroke();
    return;
  }
  if (n.type === 'customer') {
    ctx.beginPath();
    ctx.rect(x - n.r, y - n.r, n.r * 2, n.r * 2);
    ctx.fillStyle = pal.stripBuff;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.ruleStrong;
    ctx.stroke();
    return;
  }
  if (n.type === 'email') {
    ctx.beginPath();
    ctx.rect(x - 6, y - 4, 12, 8);
    ctx.fillStyle = pal.stripBuff;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.ruleStrong;
    ctx.stroke();
    return;
  }
  if (n.type === 'task') {
    ctx.font = `700 10px ${pal.data}`;
    const key = taskKey(n.label);
    const w = ctx.measureText(key).width + 10;
    roundRect(ctx, x - w / 2, y - TASK_H / 2, w, TASK_H, 3);
    ctx.fillStyle = pal.stripBlue;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.ruleStrong;
    ctx.stroke();
    ctx.fillStyle = pal.ink;
    ctx.fillText(key, x, y + 0.5);
    return;
  }
  if (n.type === 'memory') {
    ctx.beginPath();
    ctx.moveTo(x, y - n.r);
    ctx.lineTo(x + n.r, y);
    ctx.lineTo(x, y + n.r);
    ctx.lineTo(x - n.r, y);
    ctx.closePath();
    ctx.fillStyle = pal.ink2;
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, n.r, 0, TAU);
  ctx.fillStyle = pal.ink3;
  ctx.fill();
}

function drawSelection(ctx: CanvasRenderingContext2D, n: SimNode, x: number, y: number, pal: Palette) {
  ctx.lineWidth = 2;
  ctx.strokeStyle = pal.accent;
  if (n.type === 'task') {
    ctx.font = `700 10px ${pal.data}`;
    const w = ctx.measureText(taskKey(n.label)).width + 16;
    roundRect(ctx, x - w / 2, y - TASK_H / 2 - 3, w, TASK_H + 6, 5);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, Math.max(n.r, 5) + 4, 0, TAU);
  ctx.stroke();
}

export function ForceGraph({
  graph,
  hues,
  selectedId,
  onSelect,
  label,
}: {
  graph: Graph;
  hues: ReadonlyMap<ID, number>;
  selectedId?: ID;
  onSelect: (id: ID | undefined) => void;
  label: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probeRef = useRef<HTMLSpanElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | undefined>(undefined);
  const linkForceRef = useRef<ForceLink<SimNode, SimLink> | undefined>(undefined);
  const xForceRef = useRef<ForceX<SimNode> | undefined>(undefined);
  const yForceRef = useRef<ForceY<SimNode> | undefined>(undefined);
  const nodesRef = useRef(new Map<ID, SimNode>());
  const orderRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const adjacencyRef = useRef(new Map<ID, Set<ID>>());
  const signatureRef = useRef('');
  const sizeRef = useRef<Size>({ width: 0, height: 0 });
  const viewRef = useRef<View>({ k: 1, tx: 0, ty: 0 });
  const paletteRef = useRef<Palette | undefined>(undefined);
  const hoverRef = useRef<ID | undefined>(undefined);
  const selectedRef = useRef<ID | undefined>(selectedId);
  const pressRef = useRef<Press | undefined>(undefined);
  const huesRef = useRef(hues);
  const onSelectRef = useRef(onSelect);
  const frameRef = useRef(0);
  const paintRef = useRef<(animating: boolean) => void>(() => undefined);

  huesRef.current = hues;
  onSelectRef.current = onSelect;

  function shapeTo({ width, height }: Size) {
    const ratio = width && height ? width / height : 1;
    xForceRef.current?.strength(GRAVITY * Math.min(1, 1 / ratio));
    yForceRef.current?.strength(GRAVITY * Math.min(1, ratio));
  }

  function settle(heat: number, ticks: number) {
    const sim = simRef.current;
    if (!sim) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      sim.alpha(heat).tick(ticks).alpha(0);
      paintRef.current(false);
      return;
    }
    sim.alpha(heat).restart();
  }

  function requestPaint() {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      paintRef.current(false);
    });
  }

  paintRef.current = (animating: boolean) => {
    const canvas = canvasRef.current;
    const probe = probeRef.current;
    const ctx = canvas?.getContext('2d');
    const { width, height } = sizeRef.current;
    if (!canvas || !probe || !ctx || !width || !height) return;
    const pal = paletteRef.current ?? readPalette(probe);
    paletteRef.current = pal;

    const order = orderRef.current;
    const dragging = pressRef.current?.moved === true && pressRef.current.node !== undefined;
    if (!dragging) {
      const target = fitView(order, width, height);
      viewRef.current = animating ? easeView(viewRef.current, target) : target;
    }
    const { k, tx, ty } = viewRef.current;
    const sx = (n: SimNode) => tx + (n.x ?? 0) * k;
    const sy = (n: SimNode) => ty + (n.y ?? 0) * k;

    const selected = selectedRef.current;
    const hover = hoverRef.current;
    const focus = hover ?? selected;
    const near = focus ? adjacencyRef.current.get(focus) : undefined;
    const related = (id: ID) => !focus || id === focus || id === selected || near?.has(id) === true;
    const hoverNear = hover ? adjacencyRef.current.get(hover) : undefined;

    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const strong: SimLink[] = [];
    ctx.lineWidth = 1;
    ctx.strokeStyle = pal.ruleStrong;
    for (const link of linksRef.current) {
      const s = endpoint(link.source);
      const t = endpoint(link.target);
      if (!s || !t) continue;
      const touches = (id?: ID) => id !== undefined && (s.id === id || t.id === id);
      if (touches(selected) || touches(hover)) {
        strong.push(link);
        continue;
      }
      ctx.globalAlpha = focus ? 0.22 : 1;
      ctx.beginPath();
      ctx.moveTo(sx(s), sy(s));
      ctx.lineTo(sx(t), sy(t));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (const link of strong) {
      const s = endpoint(link.source);
      const t = endpoint(link.target);
      if (!s || !t) continue;
      const onSelected = selected !== undefined && (s.id === selected || t.id === selected);
      ctx.lineWidth = onSelected ? 1.5 : 1;
      ctx.strokeStyle = onSelected ? pal.accent : pal.ink3;
      ctx.beginPath();
      ctx.moveTo(sx(s), sy(s));
      ctx.lineTo(sx(t), sy(t));
      ctx.stroke();
    }

    for (const n of order) {
      ctx.globalAlpha = related(n.id) ? 1 : 0.25;
      drawShape(ctx, n, sx(n), sy(n), pal, huesRef.current.get(n.id));
    }
    ctx.globalAlpha = 1;
    const chosen = selected ? nodesRef.current.get(selected) : undefined;
    if (chosen) drawSelection(ctx, chosen, sx(chosen), sy(chosen), pal);

    for (const n of order) {
      if (n.type === 'area') continue;
      const emphasized = n.id === hover || n.id === selected;
      if (n.type !== 'person' && !emphasized && hoverNear?.has(n.id) !== true) continue;
      const text = n.type === 'person' ? firstName(n.label) : n.type === 'task' ? (emphasized ? clipText(taskTitle(n.label)) : '') : shortLabel(n);
      if (!text) continue;
      ctx.globalAlpha = related(n.id) ? 1 : 0.35;
      ctx.font = `${emphasized ? 700 : 400} 11px ${pal.ui}`;
      labelText(ctx, text, sx(n), sy(n) + labelOffset(n), n.type === 'person' ? pal.ink2 : pal.ink, pal.bg);
    }
    ctx.globalAlpha = 1;
  };

  useEffect(() => {
    const linkForce = forceLink<SimNode, SimLink>([])
      .id(d => d.id)
      .distance(l => (endpoint(l.source)?.r ?? 6) + (endpoint(l.target)?.r ?? 6) + (LINK_GAP[l.type] ?? 36));
    const xForce = forceX<SimNode>(0);
    const yForce = forceY<SimNode>(0);
    const sim = forceSimulation<SimNode, SimLink>([])
      .force('link', linkForce)
      .force('charge', forceManyBody<SimNode>().strength(d => CHARGE[d.type] ?? -90))
      .force('center', forceCenter<SimNode>(0, 0))
      .force('collide', forceCollide<SimNode>(d => d.r + (COLLIDE_GAP[d.type] ?? 5)).iterations(2))
      .force('x', xForce)
      .force('y', yForce)
      .force('bounds', boundsForce(() => sizeRef.current))
      .alphaDecay(0.035)
      .stop();
    sim.on('tick', () => paintRef.current(true));
    sim.on('end', () => paintRef.current(false));
    simRef.current = sim;
    linkForceRef.current = linkForce;
    xForceRef.current = xForce;
    yForceRef.current = yForce;

    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const measure = (width: number, height: number) => {
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      sizeRef.current = { width, height };
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      shapeTo(sizeRef.current);
    };
    if (wrap) measure(wrap.clientWidth, wrap.clientHeight);
    const resize = new ResizeObserver(entries => {
      const box = entries[0]?.contentRect;
      if (!box) return;
      const before = sizeRef.current;
      const changed = Math.abs(box.width - before.width) > 1 || Math.abs(box.height - before.height) > 1;
      measure(box.width, box.height);
      paintRef.current(false);
      if (changed && orderRef.current.length) settle(0.25, 120);
    });
    if (wrap) resize.observe(wrap);

    const invalidate = () => {
      paletteRef.current = undefined;
      requestPaint();
    };
    const theme = new MutationObserver(invalidate);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', invalidate);

    let live = true;
    const probe = probeRef.current;
    const fonts = probe ? readPalette(probe) : undefined;
    if (fonts) {
      Promise.all([
        document.fonts.load(`700 10px ${fonts.data}`),
        document.fonts.load(`700 11px ${fonts.ui}`),
        document.fonts.load(`400 11px ${fonts.ui}`),
      ]).then(() => live && requestPaint());
    }

    return () => {
      live = false;
      sim.stop();
      sim.on('tick', null).on('end', null);
      simRef.current = undefined;
      linkForceRef.current = undefined;
      xForceRef.current = undefined;
      yForceRef.current = undefined;
      signatureRef.current = '';
      resize.disconnect();
      theme.disconnect();
      scheme.removeEventListener('change', invalidate);
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, []);

  useEffect(() => {
    const sim = simRef.current;
    const linkForce = linkForceRef.current;
    if (!sim || !linkForce) return;
    const known = nodesRef.current;
    for (const node of graph.nodes) {
      const existing = known.get(node.id);
      if (!existing) continue;
      existing.label = node.label;
      existing.weight = node.weight;
    }
    const sig = signature(graph);
    if (sig === signatureRef.current) {
      requestPaint();
      return;
    }
    const firstLoad = signatureRef.current === '';
    signatureRef.current = sig;

    const ids = new Set(graph.nodes.map(n => n.id));
    const edges = graph.edges.filter(e => ids.has(e.source) && ids.has(e.target) && e.source !== e.target);
    const adjacency = new Map<ID, Set<ID>>();
    const link = (a: ID, b: ID) => {
      const set = adjacency.get(a) ?? new Set<ID>();
      set.add(b);
      adjacency.set(a, set);
    };
    for (const e of edges) {
      link(e.source, e.target);
      link(e.target, e.source);
    }

    const next = new Map<ID, SimNode>();
    for (const node of graph.nodes) {
      const existing = known.get(node.id);
      if (existing) {
        existing.type = node.type;
        existing.r = radiusFor(node.type, node.label);
        next.set(node.id, existing);
        continue;
      }
      const anchorId = [...(adjacency.get(node.id) ?? [])].find(id => known.has(id));
      const anchor = anchorId ? known.get(anchorId) : undefined;
      const fresh: SimNode = { id: node.id, type: node.type, label: node.label, weight: node.weight, r: radiusFor(node.type, node.label) };
      if (anchor?.x !== undefined && anchor.y !== undefined) {
        fresh.x = anchor.x + (Math.random() - 0.5) * 40;
        fresh.y = anchor.y + (Math.random() - 0.5) * 40;
      }
      next.set(node.id, fresh);
    }
    nodesRef.current = next;
    adjacencyRef.current = adjacency;
    orderRef.current = [...next.values()].sort((a, b) => LAYER[a.type] - LAYER[b.type]);
    linksRef.current = edges.map(e => ({ source: e.source, target: e.target, type: e.type, weight: e.weight }));

    linkForce.links([]);
    sim.nodes(orderRef.current);
    linkForce.links(linksRef.current);

    if (firstLoad) {
      sim.alpha(1).tick(320).alpha(0);
      paintRef.current(false);
      return;
    }
    settle(0.3, 160);
  }, [graph]);

  useEffect(() => {
    selectedRef.current = selectedId;
    requestPaint();
  }, [selectedId]);

  function local(e: ReactPointerEvent<HTMLCanvasElement>): Point {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function hit(p: Point): SimNode | undefined {
    const { k, tx, ty } = viewRef.current;
    const order = orderRef.current;
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i];
      if (contains(n, p.x - (tx + (n.x ?? 0) * k), p.y - (ty + (n.y ?? 0) * k))) return n;
    }
    return undefined;
  }

  function setHover(id: ID | undefined, canvas: HTMLCanvasElement) {
    canvas.style.cursor = id ? 'grab' : 'default';
    if (id === hoverRef.current) return;
    hoverRef.current = id;
    requestPaint();
  }

  function onPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    const start = local(e);
    const node = hit(start);
    pressRef.current = { start, node, moved: false };
    if (node) e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    const p = local(e);
    const press = pressRef.current;
    if (press && !press.moved && Math.hypot(p.x - press.start.x, p.y - press.start.y) >= 3) {
      press.moved = true;
      if (press.node) {
        e.currentTarget.style.cursor = 'grabbing';
        simRef.current?.alphaTarget(0.3).restart();
      }
    }
    if (!press?.node) {
      setHover(hit(p)?.id, e.currentTarget);
      return;
    }
    if (!press.moved) return;
    const { width, height } = sizeRef.current;
    const { k, tx, ty } = viewRef.current;
    press.node.fx = (Math.min(Math.max(p.x, 0), width) - tx) / k;
    press.node.fy = (Math.min(Math.max(p.y, 0), height) - ty) / k;
  }

  function release(e: ReactPointerEvent<HTMLCanvasElement>, select: boolean) {
    const press = pressRef.current;
    pressRef.current = undefined;
    if (!press) return;
    if (press.node) {
      press.node.fx = null;
      press.node.fy = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (press.moved) {
      if (press.node) simRef.current?.alphaTarget(0);
      setHover(hit(local(e))?.id, e.currentTarget);
      return;
    }
    if (!select) return;
    const id = press.node?.id;
    onSelectRef.current(id === selectedRef.current ? undefined : id);
  }

  function onPointerLeave(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (pressRef.current?.node) return;
    setHover(undefined, e.currentTarget);
  }

  return (
    <div ref={wrapRef} className="memory-graph-canvas">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={e => release(e, true)}
        onPointerCancel={e => release(e, false)}
        onPointerLeave={onPointerLeave}
      />
      <span ref={probeRef} className="memory-graph-probe" aria-hidden="true" />
    </div>
  );
}
