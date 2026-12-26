/**
 * V0.4 geography data access layer.
 * The JSON files are the source of truth; map rendering consumes normalized records.
 */
async function loadJson(path) {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error(`地理数据加载失败：${path} (HTTP ${response.status})`);
  return response.json();
}

const [cityDataset, countryDataset, aliases, sourceDataset] = await Promise.all([
  loadJson('../data/geography/cities.json'),
  loadJson('../data/geography/countries.json'),
  loadJson('../data/geography/aliases.json'),
  loadJson('../data/geography/sources.json')
]);

function assertUnique(records, label) {
  const seen = new Set();
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || !record.id.trim()) {
      throw new Error(`地理数据错误：${label} 缺少有效 id`);
    }
    if (seen.has(record.id)) throw new Error(`地理数据错误：${label} id 重复：${record.id}`);
    seen.add(record.id);
  }
  return seen;
}

const countryIds = assertUnique(countryDataset.records, 'country');
const cityIds = assertUnique(cityDataset.records, 'city');
const sourceIds = assertUnique(sourceDataset.records, 'source');

for (const city of cityDataset.records) {
  const c = city.coordinates;
  if (!Array.isArray(c) || c.length !== 2 ||
      !Number.isFinite(c[0]) || !Number.isFinite(c[1]) ||
      c[0] < -180 || c[0] > 180 || c[1] < -90 || c[1] > 90) {
    throw new Error(`地理数据错误：城市 ${city.id} 的坐标无效`);
  }
  if (!countryIds.has(city.countryId)) throw new Error(`地理数据错误：城市 ${city.id} 引用了未知国家 ${city.countryId}`);
  if (!sourceIds.has(city.sourceId)) throw new Error(`地理数据错误：城市 ${city.id} 引用了未知来源 ${city.sourceId}`);
}

const countriesById = new Map(countryDataset.records.map(x => [x.id, x]));
const sourcesById = new Map(sourceDataset.records.map(x => [x.id, x]));
const cityAliasIndex = new Map();
const countryAliasIndex = new Map();

for (const city of cityDataset.records) {
  const names = [city.id, city.name, city.nameEn, ...(aliases.cityAliases?.[city.id] || [])];
  for (const name of names) cityAliasIndex.set(String(name).trim().toLocaleLowerCase(), city.id);
}
for (const country of countryDataset.records) {
  const names = [country.id, country.iso2, country.iso3, country.isoNumeric, country.name, country.nameEn,
    ...(aliases.countryAliases?.[country.id] || [])];
  for (const name of names) countryAliasIndex.set(String(name).trim().toLocaleLowerCase(), country.id);
}

export const cities = cityDataset.records.map(city => ({
  ...city,
  en: city.nameEn,
  country: countriesById.get(city.countryId)?.name || city.countryId,
  coordinates: city.coordinates.slice()
}));
export const countries = countryDataset.records;
export const geographySources = sourceDataset.records;
export const geographyVersion = cityDataset.version;

export function getCity(idOrAlias) {
  if (idOrAlias == null) return null;
  const id = cityAliasIndex.get(String(idOrAlias).trim().toLocaleLowerCase());
  const city = id ? cityDataset.records.find(x => x.id === id) : null;
  return city ? { ...city, en: city.nameEn, country: countriesById.get(city.countryId)?.name || city.countryId, coordinates: city.coordinates.slice() } : null;
}

export function getCountry(idOrAlias) {
  if (idOrAlias == null) return null;
  const id = countryAliasIndex.get(String(idOrAlias).trim().toLocaleLowerCase());
  return id ? countriesById.get(id) || null : null;
}

export function getSource(id) {
  return id == null ? null : sourcesById.get(String(id)) || null;
}

export function getAllCities() {
  return cities.map(city => ({ ...city, coordinates: city.coordinates.slice() }));
}
