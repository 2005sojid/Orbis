import { describe, it, expect } from 'vitest';
import {
  pickName,
  pickSecondaryName,
  describeKind,
  buildingRows,
  roadRows,
  isOneway,
  heightFromTags,
  osmLink,
} from './osmTags';

const row = (rows: { label: string; value: string; href?: string }[], label: string) =>
  rows.find((r) => r.label === label);

describe('pickName', () => {
  it('prefers the Russian name for the Russian UI, then the local one', () => {
    expect(pickName({ name: 'Navoiy Teatri', 'name:ru': 'Театр Навои' })).toBe('Театр Навои');
    expect(pickName({ name: 'Navoiy Teatri' })).toBe('Navoiy Teatri');
    expect(pickName({})).toBeUndefined();
  });

  it('shows the other-language name as a subtitle, never a duplicate of the title', () => {
    expect(pickSecondaryName({ name: 'Navoiy Teatri', 'name:ru': 'Театр Навои' })).toBe('Navoiy Teatri');
    expect(pickSecondaryName({ name: 'Navoiy Teatri' })).toBeUndefined();
  });
});

describe('describeKind', () => {
  it('prefers a specific amenity/shop tag over the generic building tag', () => {
    expect(describeKind({ building: 'yes', shop: 'supermarket' })).toBe('супермаркет');
    expect(describeKind({ building: 'apartments' })).toBe('жилой дом');
    expect(describeKind({ building: 'yes' })).toBe('здание');
    expect(describeKind({})).toBeUndefined();
  });

  it('describes roads from the highway tag', () => {
    expect(describeKind({ highway: 'living_street' })).toBe('Жилая зона');
    expect(describeKind({ highway: 'residential' })).toBe('Жилая улица');
  });
});

describe('buildingRows', () => {
  it('surfaces the OSM data the old card dropped: hours, phone, site, roof, postcode', () => {
    const rows = buildingRows({
      building: 'retail',
      'addr:street': "Navoiy ko'chasi",
      'addr:housenumber': '13',
      'addr:postcode': '100011',
      'roof:shape': 'hipped',
      opening_hours: 'Mo-Sa 09:00-18:00',
      phone: '+998 71 233 90 81',
      website: 'https://gabt.uz/',
    });
    expect(row(rows, 'Адрес')?.value).toBe("Navoiy ko'chasi, 13");
    expect(row(rows, 'Индекс')?.value).toBe('100011');
    expect(row(rows, 'Крыша')?.value).toBe('вальмовая');
    expect(row(rows, 'Часы работы')?.value).toBe('Mo-Sa 09:00-18:00');
    expect(row(rows, 'Телефон')?.href).toBe('tel:+998712339081');
    expect(row(rows, 'Сайт')?.href).toBe('https://gabt.uz/');
  });

  it('links a wikipedia tag to the right language edition', () => {
    const rows = buildingRows({ building: 'yes', wikipedia: 'ru:Театр Навои' });
    expect(row(rows, 'Википедия')?.href).toBe('https://ru.wikipedia.org/wiki/%D0%A2%D0%B5%D0%B0%D1%82%D1%80_%D0%9D%D0%B0%D0%B2%D0%BE%D0%B8');
  });

  it('returns nothing for a building OSM knows nothing about', () => {
    expect(buildingRows({}).length).toBe(0);
  });
});

describe('roadRows', () => {
  it('surfaces surface, condition, lighting, sidewalk and limits', () => {
    const rows = roadRows({
      highway: 'primary',
      surface: 'asphalt',
      smoothness: 'excellent',
      lit: 'yes',
      sidewalk: 'no',
      maxspeed: '60',
      lanes: '4',
      maxweight: '4',
    });
    expect(row(rows, 'Покрытие')?.value).toBe('асфальт');
    expect(row(rows, 'Состояние')?.value).toBe('отличное');
    expect(row(rows, 'Освещение')?.value).toBe('да');
    expect(row(rows, 'Тротуар')?.value).toBe('нет');
    expect(row(rows, 'Лимит')?.value).toBe('60 км/ч');
    expect(row(rows, 'Полос')?.value).toBe('4');
    expect(row(rows, 'Ограничение массы')?.value).toBe('4 т');
  });
});

describe('isOneway', () => {
  it('reads the OSM tag first and the tile property as a fallback', () => {
    expect(isOneway({ oneway: 'yes' })).toBe(true);
    expect(isOneway({ oneway: '-1' })).toBe(true);
    expect(isOneway({ oneway: 'no' }, 1)).toBe(false); // OSM wins over the tile
    expect(isOneway({}, 1)).toBe(true);
    expect(isOneway({})).toBe(false);
  });
});

describe('heightFromTags / osmLink', () => {
  it('reads height, else levels × 3.2', () => {
    expect(heightFromTags({ height: '12.5' })).toBe(12.5);
    expect(heightFromTags({ 'building:levels': '3' })).toBeCloseTo(9.6);
    expect(heightFromTags({})).toBeUndefined();
  });
  it('links an object to openstreetmap.org', () => {
    expect(osmLink('way/1091892018')).toBe('https://www.openstreetmap.org/way/1091892018');
  });
});
