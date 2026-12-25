import cfg from '../../config/meter.json';

/** Una de las pruebas que se hacen seguidas: lo que el link lleva de más. */
interface Variant {
  name: string;
  flags?: string[];
  profile?: string;
  renderer?: string;
}

const VARIANTS = cfg.route.variants as Variant[];

const profiles = (params: URLSearchParams): string[] => (params.get('profile') ?? '').split(',').filter(Boolean);

/** Cuál es la de este link; -1 si nadie la pidió así. */
export function variantAt(params: URLSearchParams): number {
  const all = VARIANTS.flatMap(({ flags = [] }) => flags);
  const known = VARIANTS.flatMap(({ profile }) => profile ?? []);
  return VARIANTS.findIndex(
    ({ flags = [], profile, renderer }) =>
      all.every((flag) => params.has(flag) === flags.includes(flag)) && known.every((name) => profiles(params).includes(name) === (name === profile)) && (params.get('renderer') ?? undefined) === renderer,
  );
}

/** La que sigue, y el link que la abre con la página recién cargada: cambiar el lienzo en vivo hace que Safari la recargue. */
export function nextVariant(href: string): { name: string; at: number; of: number; href: string } {
  const url = new URL(href);
  const { searchParams: params } = url;
  const at = (variantAt(params) + 1) % VARIANTS.length;
  const { name, flags = [], profile, renderer } = VARIANTS[at];
  const kept = profiles(params).filter((one) => !VARIANTS.some((variant) => variant.profile === one));
  for (const flag of VARIANTS.flatMap((variant) => variant.flags ?? [])) params.delete(flag);
  params.delete('profile');
  params.delete('renderer');
  for (const flag of flags) params.set(flag, '1');
  const wanted = profile ? [...kept, profile] : kept;
  if (wanted.length) params.set('profile', wanted.join(','));
  if (renderer) params.set('renderer', renderer);
  return { name, at, of: VARIANTS.length, href: url.href };
}
