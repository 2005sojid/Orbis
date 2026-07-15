/**
 * Turning raw OSM tags into what the info cards show.
 *
 * The cards render from the object's *whole* tag map rather than from a handful
 * of parsed fields: OSM in Tashkent carries far more than height and levels —
 * opening hours, phones, roof shape, surface, lanes, Wikipedia — and anything
 * not listed here would otherwise be silently thrown away. Featured rows below
 * are the curated, human-ordered subset; everything else is still reachable
 * through the raw tag list in the card.
 */

export type Tags = Record<string, string>;

/** A rendered line in a card: label, human value, optional outbound link. */
export interface Row {
  label: string;
  value: string;
  href?: string;
}

/** Russian UI → prefer the Russian name, then the local (Uzbek) one. */
export function pickName(tags: Tags): string | undefined {
  return tags['name:ru'] || tags.name || tags['name:en'] || tags['name:uz'] || undefined;
}

/** The other-language name, shown under the title when it differs from the main one. */
export function pickSecondaryName(tags: Tags): string | undefined {
  const primary = pickName(tags);
  const other = tags.name && tags.name !== primary ? tags.name : tags['name:en'];
  return other && other !== primary ? other : undefined;
}

const YES_NO: Record<string, string> = {
  yes: 'да',
  no: 'нет',
  limited: 'частично',
  designated: 'выделено',
  permissive: 'разрешено',
  private: 'частный',
  destination: 'для местных',
};

const SURFACE: Record<string, string> = {
  asphalt: 'асфальт',
  concrete: 'бетон',
  paved: 'с покрытием',
  unpaved: 'без покрытия',
  ground: 'грунт',
  gravel: 'гравий',
  paving_stones: 'брусчатка',
  sett: 'булыжник',
  dirt: 'земля',
  sand: 'песок',
  compacted: 'уплотнённый',
  grass: 'трава',
};

const SMOOTHNESS: Record<string, string> = {
  excellent: 'отличное',
  good: 'хорошее',
  intermediate: 'среднее',
  bad: 'плохое',
  very_bad: 'очень плохое',
  horrible: 'ужасное',
};

const ROOF_SHAPE: Record<string, string> = {
  flat: 'плоская',
  gabled: 'двускатная',
  hipped: 'вальмовая',
  pyramidal: 'пирамидальная',
  dome: 'купол',
  skillion: 'односкатная',
  round: 'круглая',
  half_hipped: 'полувальмовая',
};

const MATERIAL: Record<string, string> = {
  brick: 'кирпич',
  concrete: 'бетон',
  glass: 'стекло',
  metal: 'металл',
  stone: 'камень',
  wood: 'дерево',
  plaster: 'штукатурка',
  panel: 'панель',
};

const HIGHWAY: Record<string, string> = {
  motorway: 'Автомагистраль',
  trunk: 'Магистраль',
  primary: 'Главная дорога',
  secondary: 'Второстепенная',
  tertiary: 'Третьестепенная',
  residential: 'Жилая улица',
  living_street: 'Жилая зона',
  unclassified: 'Местная дорога',
  service: 'Проезд',
  pedestrian: 'Пешеходная',
  footway: 'Тротуар',
  path: 'Тропа',
  cycleway: 'Велодорожка',
  steps: 'Лестница',
  track: 'Грунтовая',
  motorway_link: 'Съезд с автомагистрали',
  primary_link: 'Съезд',
  secondary_link: 'Съезд',
  trunk_link: 'Съезд с магистрали',
};

const KIND: Record<string, string> = {
  // amenity / shop / office / tourism / leisure values seen in Tashkent OSM
  restaurant: 'ресторан',
  cafe: 'кафе',
  fast_food: 'фастфуд',
  bar: 'бар',
  pharmacy: 'аптека',
  hospital: 'больница',
  clinic: 'клиника',
  doctors: 'врачебный кабинет',
  school: 'школа',
  kindergarten: 'детский сад',
  university: 'университет',
  college: 'колледж',
  bank: 'банк',
  atm: 'банкомат',
  fuel: 'АЗС',
  parking: 'парковка',
  police: 'полиция',
  post_office: 'почта',
  theatre: 'театр',
  cinema: 'кинотеатр',
  museum: 'музей',
  library: 'библиотека',
  place_of_worship: 'культовое сооружение',
  marketplace: 'рынок',
  mall: 'торговый центр',
  supermarket: 'супермаркет',
  convenience: 'магазин у дома',
  bakery: 'пекарня',
  clothes: 'одежда',
  hotel: 'гостиница',
  hostel: 'хостел',
  attraction: 'достопримечательность',
  government: 'госучреждение',
  company: 'офис компании',
  embassy: 'посольство',
  sports_centre: 'спорткомплекс',
  sports_hall: 'спортзал',
  stadium: 'стадион',
  fitness_centre: 'фитнес',
  park: 'парк',
  playground: 'детская площадка',
  station: 'станция',
  apartments: 'жилой дом',
  house: 'дом',
  residential: 'жилое',
  commercial: 'коммерческое',
  retail: 'торговое',
  industrial: 'промышленное',
  office: 'офисное',
  garage: 'гараж',
  garages: 'гаражи',
  hut: 'постройка',
  roof: 'навес',
  construction: 'стройка',
  yes: 'здание',
};

const MAN_MADE: Record<string, string> = {
  tower: 'башня',
  mast: 'мачта',
  water_tower: 'водонапорная башня',
  chimney: 'труба',
  storage_tank: 'резервуар',
  silo: 'силос',
};

const tr = (dict: Record<string, string>, v: string): string => dict[v] ?? v.replace(/_/g, ' ');

/** Short human label of what the object *is* (used as card subtitle and in search). */
export function describeKind(tags: Tags): string | undefined {
  const specific =
    tags.amenity ?? tags.shop ?? tags.tourism ?? tags.office ?? tags.leisure ?? tags.healthcare ?? tags.historic;
  if (specific && specific !== 'yes') return tr(KIND, specific);
  // OSM files towers, masts and chimneys under man_made, not building — without
  // this a TV tower would be described as a plain "здание", or as nothing at all.
  if (tags.man_made && MAN_MADE[tags.man_made]) return MAN_MADE[tags.man_made];
  if (tags.building && tags.building !== 'yes') return tr(KIND, tags.building);
  if (tags.highway) return HIGHWAY[tags.highway] ?? tags.highway.replace(/_/g, ' ');
  if (tags.building || tags['building:part']) return 'здание';
  return undefined;
}

/** Real building height in metres from tags (`height`, else levels × 3.2). */
export function heightFromTags(tags: Tags): number | undefined {
  const h = parseFloat(tags.height ?? '');
  if (Number.isFinite(h) && h > 0) return h;
  const levels = parseInt(tags['building:levels'] ?? '', 10);
  return Number.isFinite(levels) && levels > 0 ? levels * 3.2 : undefined;
}

/** Storeys — only the real `building:levels` tag, never an estimate. */
export function levelsFromTags(tags: Tags): number | undefined {
  const levels = parseInt(tags['building:levels'] ?? '', 10);
  return Number.isFinite(levels) && levels > 0 ? levels : undefined;
}

const url = (v: string): string | undefined => (/^https?:\/\//i.test(v) ? v : undefined);
const wikiUrl = (v: string): string => {
  const [lang, title] = v.includes(':') ? [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)] : ['en', v];
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
};

function address(tags: Tags): string | undefined {
  const street = tags['addr:street'] ?? tags['addr:place'];
  const parts = [street, tags['addr:housenumber']].filter(Boolean).join(', ');
  return parts || undefined;
}

function contactRows(tags: Tags): Row[] {
  const rows: Row[] = [];
  const phone = tags.phone ?? tags['contact:phone'];
  const site = tags.website ?? tags['contact:website'];
  const mail = tags.email ?? tags['contact:email'];
  if (tags.opening_hours) rows.push({ label: 'Часы работы', value: tags.opening_hours });
  if (phone) rows.push({ label: 'Телефон', value: phone, href: `tel:${phone.replace(/\s/g, '')}` });
  if (site) rows.push({ label: 'Сайт', value: site.replace(/^https?:\/\//, '').replace(/\/$/, ''), href: url(site) });
  if (mail) rows.push({ label: 'Почта', value: mail, href: `mailto:${mail}` });
  if (tags.wikipedia) rows.push({ label: 'Википедия', value: tags.wikipedia, href: wikiUrl(tags.wikipedia) });
  if (tags.wheelchair) rows.push({ label: 'Доступность', value: tr(YES_NO, tags.wheelchair) });
  if (tags.internet_access && tags.internet_access !== 'no') rows.push({ label: 'Интернет', value: 'есть' });
  return rows;
}

/** The curated, ordered rows for a building card. */
export function buildingRows(tags: Tags): Row[] {
  const rows: Row[] = [];
  const kind = describeKind(tags);
  if (kind) rows.push({ label: 'Тип', value: kind });
  const addr = address(tags);
  if (addr) rows.push({ label: 'Адрес', value: addr });
  if (tags['addr:postcode']) rows.push({ label: 'Индекс', value: tags['addr:postcode'] });

  const under = parseInt(tags['building:levels:underground'] ?? '', 10);
  if (Number.isFinite(under) && under > 0) rows.push({ label: 'Подземных этажей', value: String(under) });
  if (tags['roof:shape']) rows.push({ label: 'Крыша', value: tr(ROOF_SHAPE, tags['roof:shape']) });
  const material = tags['building:material'] ?? tags.material;
  if (material) rows.push({ label: 'Материал', value: tr(MATERIAL, material) });
  const year = parseInt((tags.start_date ?? tags.construction_date ?? '').slice(0, 4), 10);
  if (Number.isFinite(year) && year > 1000) rows.push({ label: 'Построено', value: String(year) });

  if (tags.operator) rows.push({ label: 'Оператор', value: tags.operator });
  if (tags.brand) rows.push({ label: 'Бренд', value: tags.brand });
  if (tags.cuisine) rows.push({ label: 'Кухня', value: tags.cuisine.replace(/_/g, ' ').replace(/;/g, ', ') });
  if (tags.religion) rows.push({ label: 'Религия', value: tags.religion.replace(/_/g, ' ') });
  if (tags.old_name ?? tags['old_name:ru']) {
    rows.push({ label: 'Прежнее название', value: (tags['old_name:ru'] ?? tags.old_name)!.split(';')[0] });
  }
  rows.push(...contactRows(tags));
  if (tags.description) rows.push({ label: 'Описание', value: tags.description });
  return rows;
}

/** The curated, ordered rows for a road card. */
export function roadRows(tags: Tags): Row[] {
  const rows: Row[] = [];
  if (tags.ref) rows.push({ label: 'Номер', value: tags.ref });
  if (tags.maxspeed) rows.push({ label: 'Лимит', value: `${tags.maxspeed} км/ч` });
  const lanes = parseInt(tags.lanes ?? '', 10);
  if (Number.isFinite(lanes) && lanes > 0) rows.push({ label: 'Полос', value: String(lanes) });
  if (tags['turn:lanes']) {
    rows.push({ label: 'Разметка полос', value: tags['turn:lanes'].split('|').join(' · ').replace(/_/g, ' ') });
  }
  if (tags.surface) rows.push({ label: 'Покрытие', value: tr(SURFACE, tags.surface) });
  if (tags.smoothness) rows.push({ label: 'Состояние', value: tr(SMOOTHNESS, tags.smoothness) });
  if (tags.lit) rows.push({ label: 'Освещение', value: tr(YES_NO, tags.lit) });
  if (tags.sidewalk) rows.push({ label: 'Тротуар', value: tr(YES_NO, tags.sidewalk) });
  const cycle = tags.cycleway ?? tags['cycleway:both'] ?? tags.bicycle;
  if (cycle) rows.push({ label: 'Велодоступ', value: tr(YES_NO, cycle) });
  if (tags.maxweight) rows.push({ label: 'Ограничение массы', value: `${tags.maxweight} т` });
  if (tags.maxheight) rows.push({ label: 'Ограничение высоты', value: `${tags.maxheight} м` });
  if (tags.width) rows.push({ label: 'Ширина', value: `${tags.width} м` });
  if (tags.incline) rows.push({ label: 'Уклон', value: tags.incline });
  if (tags.service) rows.push({ label: 'Назначение', value: tags.service.replace(/_/g, ' ') });
  if (tags.access) rows.push({ label: 'Доступ', value: tr(YES_NO, tags.access) });
  if (tags.old_name ?? tags['old_name:ru']) {
    rows.push({ label: 'Прежнее название', value: (tags['old_name:ru'] ?? tags.old_name)!.split(';')[0] });
  }
  rows.push(...contactRows(tags));
  return rows;
}

/** True when the way is one-way (tile `oneway` is 1/0, OSM's is yes/no/-1). */
export function isOneway(tags: Tags, tileOneway?: unknown): boolean {
  const t = tags.oneway;
  if (t) return t === 'yes' || t === '1' || t === '-1';
  return tileOneway === 1 || tileOneway === '1' || tileOneway === true;
}

/** Link to the object on openstreetmap.org (`way/123`, `node/456`). */
export function osmLink(osmId: string): string {
  return `https://www.openstreetmap.org/${osmId}`;
}
