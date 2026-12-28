'use strict';
const __psp_module0 = (() => {
'use strict';

// Invocation context follows nested helpers without storing mutable state on the source.
const { AsyncLocalStorage } = require('node:async_hooks');
const sourceRequests = new AsyncLocalStorage();
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const context = name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1];
      const signal = context?.signal ?? sourceRequests.getStore();
      signal?.throwIfAborted();
      return sourceRequests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}
function requestSignal(controller) {
  const signal = sourceRequests.getStore();
  signal?.throwIfAborted();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  return () => signal?.removeEventListener('abort', abort);
}

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

const LAYOUT = Object.freeze({ portrait: 'portrait', grid: 'grid' });
const CONTENT = Object.freeze({ complete: 'complete', firstPage: 'firstPage' });
const PERSON = Object.freeze({ actor: 'Actor' });
const CATEGORIES = { home: '推荐', movie: '电影', tv: '剧集', anime: '动漫' };
const RAILS = {
  trending_movies: ['正在热播', 'movie', { category: 'trending' }],
  popular_movies: ['热门电影', 'movie', { category: 'popular' }],
  popular_tv: ['热门剧集', 'tv', { category: 'popular' }],
  popular_anime: ['热门动漫', 'anime', { category: 'popular' }],
  new_releases: ['最新电影', 'movie', { category: 'new_releases' }],
  action_movies: ['动作电影', 'movie', { genre: '28' }],
  scifi_movies: ['科幻电影', 'movie', { genre: '878' }],
  thriller_movies: ['惊悚电影', 'movie', { genre: '53' }],
  comedy_movies: ['喜剧电影', 'movie', { genre: '35' }],
  airing_anime: ['连载动漫', 'anime', { category: 'airing' }],
};
const GENRES = {
  movie: [['28', '动作'], ['12', '冒险'], ['16', '动画'], ['35', '喜剧'], ['80', '犯罪'], ['18', '剧情'], ['14', '奇幻'], ['27', '恐怖'], ['9648', '悬疑'], ['10749', '爱情'], ['878', '科幻'], ['53', '惊悚']],
  tv: [['10759', '动作冒险'], ['16', '动画'], ['35', '喜剧'], ['80', '犯罪'], ['99', '纪录'], ['18', '剧情'], ['10751', '家庭'], ['10762', '儿童'], ['9648', '悬疑'], ['10763', '新闻'], ['10764', '真人秀'], ['10765', '科幻奇幻'], ['10766', '肥皂剧'], ['10767', '脱口秀'], ['10768', '战争政治'], ['37', '西部']],
  anime: ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mystery', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller'].map(name => [name, name]),
};

class FramexSource {
  id = 'framex';
  name = 'FrameX';
  config = {
    serverUrl: 'https://api.framextv.tech',
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    options: { audio: 'sub' },
  };

  initialize() {
    this.config.serverUrl = httpUrl(this.config.serverUrl).origin;
    if (!['sub', 'dub'].includes(this.config.options.audio)) throw new Error('audio 必须是 sub 或 dub');
  }

  getCategories() {
    return Object.entries(CATEGORIES).filter(([id]) => id !== 'home').map(([id, name]) => ({ id, name }));
  }

  getFilters({ categoryId }) {
    const type = category(categoryId);
    if (type === 'home') return [];
    const anime = type === 'anime';
    return [
      filter('genre', GENRES[type]),
      filter('year', Array.from({ length: 15 }, (_, index) => { const year = String(new Date().getFullYear() - index); return [year, year]; })),
      filter('rating', [['8', '8 分以上'], ['7', '7 分以上'], ['6', '6 分以上']]),
      filter('sort', anime ? [['TRENDING_DESC', '热播'], ['POPULARITY_DESC', '热门'], ['SCORE_DESC', '评分'], ['START_DATE_DESC', '最新']] : [['popularity.desc', '热门'], ['vote_average.desc', '评分'], ['primary_release_date.desc', '最新'], ['primary_release_date.asc', '最早']]),
      ...(anime ? [filter('season', [['WINTER', '冬季'], ['SPRING', '春季'], ['SUMMER', '夏季'], ['FALL', '秋季']]), filter('status', [['RELEASING', '连载'], ['FINISHED', '完结']])] : []),
    ];
  }

  async getHome() {
    const data = await this._request('/api/home');
    if (!data.hero) return [];
    const sections = [{ id: 'banner', contentType: CONTENT.complete, items: mapVideos([data.hero]), query: { url: 'framex://hero' } }];
    for (const [id, raw] of Object.entries(requireObject(data.rails))) {
      const definition = RAILS[id];
      if (!definition) throw new Error(`未知的 FrameX 首页区块：${id}`);
      const [title, mediaType, filters] = definition;
      const page = videoPage(raw, mediaType);
      sections.push({ id, title, type: LAYOUT.portrait, query: { url: discoveryUrl(mediaType, filters), pageSize: 20 }, contentType: CONTENT.firstPage, items: page.items, nextCursor: page.nextCursor });
    }
    return sections;
  }

  async getVideos(query = {}) {
    const page = cursorPage(query.cursor);
    const pageSize = integer(query.pageSize ?? 20, 'pageSize');
    if (query.url === 'framex://hero') {
      const data = await this._request('/api/home');
      const list = data.hero ? mapVideos([data.hero]) : [];
      return { items: list.slice((page - 1) * pageSize, page * pageSize), nextCursor: page * pageSize < list.length ? `p:${page + 1}` : null };
    }
    let url = query.url;
    if (url == null) {
      const type = category(query.categoryId);
      const filters = Object.values(query.filters ?? {}).some(Boolean) ? query.filters : { category: type === 'home' ? 'trending' : 'popular' };
      url = discoveryUrl(type === 'home' ? 'movie' : type, filters);
    }
    const target = new URL(url, this.config.serverUrl);
    if (target.origin !== new URL(this.config.serverUrl).origin || !['/api/discover', '/anime/api/discover'].includes(target.pathname)) throw new Error('不支持的 FrameX 列表定位符');
    const mediaType = target.pathname.startsWith('/anime/') ? 'anime' : target.searchParams.get('type');
    if (!['movie', 'tv', 'anime'].includes(mediaType)) throw new Error('列表缺少有效的 type');
    target.searchParams.set('page', String(page));
    if (mediaType === 'anime') target.searchParams.set('perPage', String(pageSize));
    return videoPage(await this._request(target.href), mediaType);
  }

  async search(query) {
    const page = integer(query?.page ?? 1, 'page');
    integer(query?.pageSize ?? 20, 'pageSize');
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const keyword = query.keyword.trim();
    if (!keyword) return [];
    const data = await this._request('/api/search', { q: keyword, type: 'all', page });
    return mapVideos(data.results);
  }

  async getDetail({ videoId }) {
    const { type, id } = videoTarget(videoId);
    if (type === 'anime') {
      const media = await this._animeMeta(id);
      const episodes = animeEpisodes(media);
      return {
        ...mapVideo(media), overview: plainText(media.description), genres: requireList(media.genres), childCount: episodes?.length,
        groups: await this._withProviders(type, [{ id: 'main', name: media.format === 'MOVIE' ? '正片' : '选集', episodes }]),
      };
    }
    const data = await this._request('/api/details', { id, type });
    if (String(data.id) !== id || !data.title) throw new Error('FrameX 未返回对应的视频详情');
    const groups = type === 'movie' ? [{ id: 'main', name: '正片', episodes: [{ id: 'main', name: '正片', playId: '1' }] }] : requireList(data.seasons).map(item => ({
      id: `season:${integer(item.number ?? item.season_number, 'season', 0)}`, name: text(item.name) || `第 ${item.number ?? item.season_number} 季`,
    }));
    const similar = mapVideos([...requireList(data.recommendations ?? []), ...requireList(data.similar ?? [])], type).filter(item => item.id !== videoId);
    return {
      ...mapVideo(data, type), overview: plainText(data.overview), genres: requireList(data.genres), duration: (Number(data.runtime) || 0) * 60,
      people: requireList(data.cast ?? []).map(item => ({ id: text(item.id), name: text(item.name), role: text(item.character), poster: text(item.profile || item.profile_path), type: PERSON.actor })),
      groups: await this._withProviders(type, groups), similarVideos: [...new Map(similar.map(item => [item.id, item])).values()],
    };
  }

  async getEpisodes(query) {
    const { type, id } = videoTarget(query?.videoId);
    const group = playbackGroup(query.groupId, type);
    if (type === 'movie') return [{ id: 'main', name: '正片', playId: '1' }];
    if (type === 'anime') {
      const episodes = animeEpisodes(await this._animeMeta(id));
      if (!episodes) throw new Error('FrameX 尚未提供动漫集数');
      return episodes;
    }
    const data = await this._request('/api/season', { id, season: group.season });
    return requireList(data.episodes).map(item => {
      const number = integer(item.number ?? item.episode_number, 'episode');
      return { id: text(item.id) || String(number), name: `第 ${number} 集${item.name ? ` · ${item.name}` : ''}`, playId: String(number) };
    });
  }

  async resolve(query) {
    const { type, id } = videoTarget(query?.videoId);
    requireId(query?.episodeId, 'episodeId');
    const groupId = optionalText(query.groupId, 'groupId');
    const qualityId = optionalText(query.qualityId, 'qualityId');
    const expiresAt = optionalText(query.expiresAt, 'expiresAt');
    const group = playbackGroup(groupId ?? (type === 'tv' ? '' : 'main'), type);
    if (isHttpUrl(query.url) && (expiresAt == null || Date.parse(expiresAt) > Date.now())) {
      const url = text(query.url);
      return expiresAt == null ? url : { url, expiresAt };
    }
    const args = {
      id, type, season: group.season, episode: 1,
      provider: (group.provider ?? this.config.options[type === 'anime' ? 'animeProvider' : 'provider']) || undefined,
    };
    if (type === 'tv') {
      args.episode = integer(Number(query.playId), 'playId');
    } else if (type === 'anime') {
      const media = await this._animeMeta(id);
      args.type = media.format === 'MOVIE' ? 'movie' : 'tv';
      args.episode = integer(Number(optionalText(query.playId, 'playId') ?? query.episodeId), 'episode');
      args.title = media.title;
      args.sub_type = group.audio ?? this.config.options.audio;
    }
    const data = await this._request(type === 'anime' ? '/anime/api/stream' : '/api/stream', args);
    if (args.provider && data.provider !== args.provider) throw new Error(`FrameX 所选线路 ${args.provider} 未返回播放资源`);
    const qualities = requireList(data.sources).map((item, index) => ({
      id: `${data.provider || 'auto'}:${index}`, name: [item.quality, item.server].filter(Boolean).join(' · ') || `线路 ${index + 1}`,
      url: httpUrl(item.url, this.config.serverUrl).href, headers: { ...data.headers, ...item.headers },
    }));
    const selected = qualityId == null ? qualities[0] : qualities.find(item => item.id === qualityId);
    if (!selected) throw new Error('FrameX 未返回所选版本的播放地址');
    return { url: selected.url, headers: selected.headers, qualityId: selected.id, qualities };
  }

  async _withProviders(type, groups) {
    if (!groups.length) return [];
    const data = await this._request(type === 'anime' ? '/anime/api/providers' : '/api/providers');
    const providers = requireList(data.providers).map(provider => {
      const id = requireId(provider.id, 'provider.id');
      const name = requireId(provider.name, 'provider.name');
      const audio = type === 'anime' ? provider.audio ?? (id.endsWith('_dub') ? 'dub' : 'sub') : undefined;
      if (audio != null && !['sub', 'dub'].includes(audio)) throw new Error('FrameX 线路音轨无效');
      return { id: encodeURIComponent(id) + (audio ? `@${audio}` : ''), name };
    });
    providers.unshift({ id: '', name: '默认线路' });
    return groups.flatMap(group => providers.map(provider => ({
      ...(provider.id ? {} : group),
      id: provider.id ? `${group.id}@${provider.id}` : group.id,
      name: type === 'tv' ? `${group.name} · ${provider.name}` : provider.name,
    })));
  }

  async _animeMeta(id) {
    const data = await this._request('/anime/api/meta', { id });
    const media = requireObject(data.meta);
    const title = text(media.title?.english || media.title?.romaji || media.title?.native);
    if (String(media.id) !== id || !title || !['MOVIE', 'TV', 'TV_SHORT', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'].includes(media.format)) throw new Error('FrameX 未返回对应的动漫详情');
    return { ...media, type: 'anime', title, poster: media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium, backdrop: media.bannerImage, year: media.seasonYear, rating: Number(media.averageScore) / 10 };
  }

  async _request(target, args = {}) {
    let url = new URL(target, this.config.serverUrl);
    if (url.origin !== new URL(this.config.serverUrl).origin) throw new Error('禁止向其他站点发送 FrameX 请求');
    for (const [key, value] of Object.entries(args)) if (value != null) url.searchParams.set(key, String(value));
    const headers = { 'accept-encoding': 'gzip, deflate, br', ...this.config.headers };
    const maxBytes = 16 * 1024 * 1024;
    const controller = new AbortController();
    const unlink = requestSignal(controller);
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      for (let redirects = 3; ; redirects--) {
        const client = url.protocol === 'https:' ? https : http;
        const response = await new Promise((resolve, reject) => {
          client.get(url, { agent: false, signal: controller.signal, headers }, resolve).on('error', reject);
        });
        try {
          const status = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
            const next = httpUrl(response.headers.location, url);
            if (!redirects || next.origin !== url.origin) throw new Error('不支持的 FrameX 重定向');
            url = next;
            continue;
          }
          if (status < 200 || status >= 300) throw new Error(`FrameX HTTP ${status}`);
          const chunks = [];
          let size = 0;
          for await (const chunk of response) { size += chunk.length; if (size > maxBytes) throw new Error('FrameX 响应超过 16 MB'); chunks.push(chunk); }
          let body = Buffer.concat(chunks);
          const decompress = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[text(response.headers['content-encoding'])];
          if (decompress) body = decompress(body, { maxOutputLength: maxBytes });
          const data = JSON.parse(body.toString('utf8'));
          const providerList = ['/api/providers', '/anime/api/providers'].includes(url.pathname) && data?.success == null && Array.isArray(data?.providers);
          if (data?.success !== true && !providerList) throw new Error(text(data?.error || data?.message) || 'FrameX 请求失败');
          return data;
        } finally { response.destroy(); }
      }
    } catch (error) {
      sourceRequests.getStore()?.throwIfAborted();
      throw error;
    } finally { clearTimeout(timer); unlink(); }
  }
}

const __psp_export = invocationMethods(FramexSource);

function text(value) { return value == null ? '' : String(value); }
function plainText(value) { return text(value).replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim(); }
function requireList(value) { if (!Array.isArray(value)) throw new Error('FrameX 返回值必须是数组'); return value; }
function requireObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('FrameX 返回值必须是对象'); return value; }
function requireId(value, name) { if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} 必须是非空字符串`); return value; }
function optionalText(value, name) {
  if (value == null || typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} 必须是字符串`);
  return value;
}
function integer(value, name, minimum = 1) { if (!Number.isSafeInteger(value) || value < minimum) throw new TypeError(`${name} 必须是${minimum === 0 ? '非负' : '正'}整数`); return value; }
function httpUrl(value, base = undefined) { requireId(value, 'url'); const url = new URL(value, base); if (!['https:', 'http:'].includes(url.protocol)) throw new Error('地址必须是 HTTP(S)'); return url; }
function isHttpUrl(value) { try { return typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }
function category(value) { const id = value ?? 'home'; if (typeof id !== 'string' || !Object.hasOwn(CATEGORIES, id)) throw new Error(`未知的 FrameX 分类：${id}`); return id; }
function videoTarget(value) { requireId(value, 'videoId'); const match = /^(movie|tv|anime):([1-9]\d*)$/.exec(value); if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error('videoId 必须包含媒体类型和有效 ID'); return { type: match[1], id: match[2] }; }
function playbackGroup(value, type) {
  const [base, provider, audio, ...extra] = requireId(value, 'groupId').split('@');
  if (extra.length || provider === '' || (type !== 'tv' && base !== 'main') || (audio != null && (type !== 'anime' || !['sub', 'dub'].includes(audio)))) throw new Error('无效的 FrameX 播放分组');
  const season = type === 'tv' ? /^season:(\d+)$/.exec(base) : null;
  if (type === 'tv' && !season) throw new Error('无效的 FrameX 季分组');
  return { season: season ? integer(Number(season[1]), 'season', 0) : 1, provider: provider == null ? undefined : requireId(decodeURIComponent(provider), 'provider'), audio };
}
function filter(id, entries) { return { id, defaultValue: '', filters: [{ id: '', name: '全部' }, ...entries.map(([id, name]) => ({ id, name }))] }; }
function discoveryUrl(type, filters = {}) {
  const anime = type === 'anime';
  const params = new URLSearchParams(anime ? {} : { type });
  const keys = anime ? { year: 'seasonYear', rating: 'minScore', genre: 'genre', sort: 'sort', season: 'season', status: 'status', category: 'category' } : { year: 'year', rating: 'min_rating', genre: 'genre', sort: 'sort', category: 'category' };
  for (const [key, value] of Object.entries(filters)) {
    if (!keys[key] || typeof value !== 'string') throw new Error(`不支持的 FrameX 筛选：${key}`);
    if (value) params.set(keys[key], anime && key === 'rating' ? String(Number(value) * 10) : value);
  }
  return `${anime ? '/anime' : ''}/api/discover?${params}`;
}
function mapVideo(item, fallbackType = undefined) {
  const type = item.type ?? fallbackType;
  const id = type === 'anime' ? item.anilistId ?? item.id : item.id;
  if (!['movie', 'tv', 'anime'].includes(type) || !/^[1-9]\d*$/.test(text(id)) || !item.title) throw new Error('FrameX 视频缺少 ID、类型或名称');
  return { id: `${type}:${id}`, name: text(item.title), poster: text(item.poster || item.image), backdrop: text(item.backdrop), year: Number.parseInt(item.year, 10) || 0, rating: Number(item.rating) || 0, type, tags: requireList(item.genres ?? []) };
}
function mapVideos(items, type = undefined) { return requireList(items).map(item => mapVideo(item, type)); }
function videoPage(data, type) {
  // The home API represents empty anime rails as page 0 of 0.
  if (data.page === 0 && data.totalPages === 0 && requireList(data.results).length === 0) {
    return { items: [], nextCursor: null };
  }
  const current = integer(data.page, 'page');
  const total = integer(data.totalPages, 'totalPages', 0);
  return { items: mapVideos(data.results, type), nextCursor: current < total ? `p:${current + 1}` : null };
}
function animeEpisodes(media) {
  const count = media.status === 'NOT_YET_RELEASED' ? 0 : media.episodes ?? (media.nextAiringEpisode?.episode ? media.nextAiringEpisode.episode - 1 : media.format === 'MOVIE' ? 1 : undefined);
  if (count == null) return undefined;
  integer(count, 'episodes', 0);
  return Array.from({ length: count }, (_, index) => ({ id: String(index + 1), name: `第 ${index + 1} 集`, playId: String(index + 1) }));
}

function cursorPage(cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== 'string' || !/^p:[1-9]\d*$/.test(cursor)) throw new TypeError('Invalid numbered cursor');
  const page = Number(cursor.slice(2));
  if (!Number.isSafeInteger(page)) throw new TypeError('Invalid numbered cursor');
  return page;
}

;return __psp_export;
})();
const __psp_module1 = (() => {
'use strict';

// Invocation context follows nested helpers without storing mutable state on the source.
const { AsyncLocalStorage } = require('node:async_hooks');
const sourceRequests = new AsyncLocalStorage();
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const context = name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1];
      const signal = context?.signal ?? sourceRequests.getStore();
      signal?.throwIfAborted();
      return sourceRequests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}
function requestSignal(controller) {
  const signal = sourceRequests.getStore();
  signal?.throwIfAborted();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  return () => signal?.removeEventListener('abort', abort);
}

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

class CmsSource {
  id = 'cms';
  name = '非凡';
  config = {
    serverUrl: 'http://api.ffzyapi.com/api.php/provide/vod/from/ffm3u8',
    headers: { 'User-Agent': 'PanPlayer', Accept: 'application/json' }, options: { ignoreClassName: ['伦理片'] },
  };

  _mediaTypes = new Map();

  async initialize() {
    const url = new URL(this.config.serverUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('serverUrl 必须是 HTTP(S) 地址');
    this.config.serverUrl = url.href;
  }

  async getCategories() {
    const data = await this._request();
    const ignored = (this.config.options.ignoreClassName ?? ['伦理片']).map(name => name.toLowerCase());
    const classes = requireList(data.class).filter(item => !ignored.some(name => text(item.type_name).toLowerCase().includes(name)));
    this._mediaTypes.clear();
    return classes.filter(item => !Number(item.type_pid)).map(item => {
      const id = text(item.type_id);
      const children = classes.filter(child => Number(child.type_pid) && text(child.type_pid) === id)
        .map(child => ({ id: text(child.type_id), name: text(child.type_name) }));
      const label = text(item.type_name);
      const type = ['电影片', '电影'].includes(label) ? 'movie' : ['连续剧', '电视剧', '剧集'].includes(label) ? 'tv' : null;
      if (type) {
        this._mediaTypes.set(id, type);
        for (const child of children) this._mediaTypes.set(child.id, type);
      }
      return {
        id, name: text(item.type_name), ...(children.length ? {
          filters: [{
            id: 'id', defaultValue: children[0].id, filters: children,
          }]
        } : {})
      };
    });
  }

  async getHome() {
    const query = { categoryId: '', pageSize: 18 };
    const { items, nextCursor } = await this.getVideos(query);
    return [/** @type {const} */ ({ id: 'latest', type: 'portrait', contentType: 'firstPage', query, items, nextCursor })];
  }

  async getVideos(query = {}) {
    const page = cursorPage(query.cursor);
    const pageSize = positiveInteger(query.pageSize ?? 18, 'pageSize');
    const type = query.filters?.id ?? query.categoryId ?? '';
    const data = await this._request({ ac: 'detail', pg: page, pagesize: pageSize, ...(!query.url ? { t: type } : {}) }, query.url);
    const pages = Number(data.pagecount);
    if (!Number.isSafeInteger(pages) || pages < 0) throw new Error('CMS 响应缺少有效的 pagecount');
    return { items: mapVideos(data.list, this._mediaTypes), nextCursor: page < pages ? `p:${page + 1}` : null };
  }

  async search(query) {
    const page = positiveInteger(query?.page ?? 1, 'page');
    const pageSize = positiveInteger(query?.pageSize ?? 5, 'pageSize');
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const keyword = query.keyword.trim();
    if (!keyword) return [];
    const data = await this._request({ ac: 'detail', wd: keyword, pg: page, pagesize: pageSize });
    return mapVideos(data.list, this._mediaTypes);
  }

  async getDetail({ videoId }) {
    requireId(videoId, 'videoId');
    const data = await this._request({ ac: 'detail', ids: videoId });
    const item = requireList(data.list)[0];
    if (!item?.vod_name) throw new Error('CMS 详情接口未返回视频');
    const delimiter = item.vod_play_note || '$$$';
    const lines = text(item.vod_play_url).split(delimiter);
    const groups = text(item.vod_play_from).split(delimiter).flatMap((name, i) => name ? [{
      id: String(i), name, episodes: text(lines[i]).split('#').flatMap((value, j) => {
        const separator = value.indexOf('$');
        const target = value.slice(separator + 1).trim();
        if (separator < 0 || !target) return [];
        return [{ id: `${i}-${j}`, name: value.slice(0, separator) || `第 ${j + 1} 集`, ...(isHttpUrl(target) ? { url: target } : { playId: target }) }];
      }),
    }] : []);
    return {
      ...mapVideo(item, this._mediaTypes), id: videoId, overview: text(item.vod_content), country: text(item.vod_area), groups,
      people: [...people(item.vod_director, 'Director', 2), ...people(item.vod_actor, 'Actor', 8), ...people(item.vod_writer, 'Writer', 2)],
    };
  }

  async resolve(query) {
    requireId(query?.videoId, 'videoId');
    requireId(query?.episodeId, 'episodeId');
    const url = optionalText(query.url, 'url') ?? optionalText(query.playId, 'playId');
    if (!isHttpUrl(url)) throw new Error('CMS 未提供可直接播放的 HTTP(S) 地址');
    return text(url);
  }

  async _request(query = {}, target = this.config.serverUrl) {
    let url = new URL(target, this.config.serverUrl);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const headers = { 'accept-encoding': 'gzip, deflate, br', ...this.config.headers };
    const controller = new AbortController();
    const unlink = requestSignal(controller);
    const timer = setTimeout(() => controller.abort(), 30_000);
    const maxBytes = 16 * 1024 * 1024;
    try {
      for (let redirects = 5; ; redirects--) {
        const client = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
        if (!client) throw new Error(`Unsupported CMS protocol: ${url.protocol}`);
        const response = await new Promise((resolve, reject) => {
          client.get(url, { agent: false, signal: controller.signal, headers }, resolve).on('error', reject);
        });
        try {
          const status = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
            const next = new URL(response.headers.location, url);
            if (!redirects) throw new Error('CMS 重定向次数过多');
            if (next.origin !== url.origin) throw new Error('CMS 禁止跨站重定向携带登录凭证');
            url = next;
            continue;
          }
          if (status < 200 || status >= 300) throw new Error(`CMS request failed with HTTP ${status}`);
          const chunks = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > maxBytes) throw new Error('CMS response exceeds 16 MB.');
            chunks.push(chunk);
          }
          let body = Buffer.concat(chunks);
          const decompress = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[text(response.headers['content-encoding'])];
          if (decompress) body = decompress(body, { maxOutputLength: maxBytes });
          const data = JSON.parse(body.toString('utf8'));
          if (data?.code != null && ![1, 200].includes(Number(data.code))) throw new Error(text(data.msg) || 'CMS 请求失败');
          return data;
        } finally { response.destroy(); }
      }
    } catch (error) {
      sourceRequests.getStore()?.throwIfAborted();
      if (controller.signal.aborted) throw new Error('CMS request timed out.');
      throw error;
    } finally { clearTimeout(timer); unlink(); }
  }
}

const __psp_export = invocationMethods(CmsSource);

function mapVideos(list, types) { return requireList(list).map(item => mapVideo(item, types)).filter(item => item.id && item.name); }
function mapVideo(item, types) {
  const category = text(item?.type_name);
  const type = types.get(text(item?.type_id)) || category;
  return {
    id: text(item?.vod_id), name: text(item?.vod_name), poster: text(item?.vod_pic), backdrop: text(item?.vod_pic_slide),
    updateInfo: text(item?.vod_remarks), type,
    year: Number.parseInt(item?.vod_year, 10) || 0, rating: Number.parseFloat(item?.vod_douban_score) || 0,
    tags: [...new Set([...(type !== category ? [category] : []), ...text(item?.vod_class).split(',')].map(value => value.trim()).filter(Boolean))], duration: parseDuration(item?.vod_duration),
  };
}
function people(value, type, limit) { return text(value).split(',').map(name => name.trim()).filter(Boolean).slice(0, limit).map(name => ({ name, type })); }
function requireList(value) { if (!Array.isArray(value)) throw new Error('CMS 响应缺少数组'); return value; }
function requireId(value, name) { if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} 必须是非空字符串`); return value; }
function optionalText(value, name) {
  if (value == null || typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} 必须是字符串`);
  return value;
}
function positiveInteger(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须是正整数`); return value; }
function text(value) { return value == null ? '' : String(value); }
function isHttpUrl(value) { try { return typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }
function parseDuration(value) {
  const input = text(value).replace(/\s+/g, '').toLowerCase();
  if (/^\d+$/.test(input)) return Number(input) * 60;
  const clock = input.match(/^(\d+):(\d+)(?::(\d+))?$/);
  if (clock) return clock[3] == null ? Number(clock[1]) * 60 + Number(clock[2]) : Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  return (Number(input.match(/(\d+)(?:小时|h)/)?.[1]) || 0) * 3600 + (Number(input.match(/(\d+)(?:分钟|min|m)/)?.[1]) || 0) * 60 + (Number(input.match(/(\d+)(?:秒|s)/)?.[1]) || 0);
}

function cursorPage(cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== 'string' || !/^p:[1-9]\d*$/.test(cursor)) throw new TypeError('Invalid numbered cursor');
  const page = Number(cursor.slice(2));
  if (!Number.isSafeInteger(page)) throw new TypeError('Invalid numbered cursor');
  return page;
}

;return __psp_export;
})();
const __psp_module2 = (() => {
'use strict';

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { createHmac, randomBytes } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const requests = new AsyncLocalStorage();
const LAYOUT = Object.freeze({ portrait: 'portrait', landscape: 'landscape' });
const CONTENT = Object.freeze({ preview: 'preview', complete: 'complete', firstPage: 'firstPage' });
const PERSON = Object.freeze({ director: 'Director', actor: 'Actor' });
const CATEGORIES = [
  ['home', '推荐'], ['series', '电视剧'], ['movie', '电影'], ['short_drama', '短剧'],
  ['anime', '动漫'], ['variety', '综艺'], ['documentary', '纪录片'],
];
const BROWSE_FIELDS = ['kind', 'sort', 'window', 'q', 'query_mode', 'year', 'area', 'genre', 'language', 'hot_list_key', 'include_unavailable'];

class DpdSource {
  id = 'dpd';
  name = '大排档';
  config = {
    serverUrl: 'https://dongpian19.com',
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/155.0.0.0 Safari/537.36' },
  };
  _initialization;

  initialize() {
    this._origin();
    this._initialization = undefined;
  }

  getCategories() {
    return CATEGORIES.filter(([id]) => id !== 'home').map(([id, name]) => ({ id, name, filters: [] }));
  }

  async getHome() {
    const data = await this._request('/v1/feed/home', { scope: 'public', mode: 'preview', sections: 11, cards: 10 });
    const isFeatured = block => block.type === 'banner' || block.type === 'hero';
    const blocks = array(data.sections, this.name).filter(block =>
      block.browse?.params?.kind !== 'sports' &&
      !['movie_upcoming', 'movie_nowplaying'].includes(block.browse?.params?.hot_list_key)
    );
    const sections = blocks.map(block => {
      const browse = block.browse;
      const url = browse?.method === 'GET' && browse.path === '/v1/browse/catalog'
        ? `dpd://browse?${new URLSearchParams(browse.params).toString()}` : undefined;
      return {
        id: textId(block.id, 'section.id'), title: plain(block.title),
        type: isFeatured(block) ? LAYOUT.landscape : LAYOUT.portrait,
        items: this._videos(block.cards), contentType: url ? CONTENT.preview : CONTENT.complete,
        ...(url ? { query: { url } } : {}),
      };
    });
    const featuredIndex = blocks.findIndex((block, index) => isFeatured(block) && sections[index].items.length);
    if (featuredIndex > 0) sections.unshift(...sections.splice(featuredIndex, 1));
    // The app builds the carousel from the first populated section.
    return sections.filter(section => section.items.length > 0);
  }

  async getVideos(query = {}) {
    const limit = Math.min(positive(query.pageSize ?? 20, 'pageSize'), 50);
    let args;
    if (query.url) {
      const url = new URL(query.url);
      if (url.protocol !== 'dpd:' || url.host !== 'browse' || url.pathname || url.username || url.password || url.hash) {
        throw new Error(`无效的 ${this.name} 列表定位符`);
      }
      args = Object.fromEntries(url.searchParams);
    } else {
      const kind = category(query.categoryId ?? 'home', this.name);
      if (kind === 'short_drama') {
        if (query.cursor != null && (typeof query.cursor !== 'string' || !query.cursor || query.cursor.length > 8192)) throw new Error(`无效的 ${this.name} cursor`);
        const data = await this._request('/v1/short-drama/feed', { limit: Math.min(limit, 20), cursor: query.cursor });
        if (data.next_cursor != null && (typeof data.next_cursor !== 'string' || !data.next_cursor || data.next_cursor === query.cursor)) throw new Error(`${this.name} 短剧游标未前进`);
        return { items: this._videos(data.items), nextCursor: data.next_cursor ?? null };
      }
      args = { sort: 'trending', window: 'week', ...(kind !== 'home' ? { kind } : {}) };
    }
    const page = cursorPage(query.cursor, this.name);
    const params = Object.fromEntries(BROWSE_FIELDS.filter(key => args[key] != null && args[key] !== '' && args[key] !== 'all').map(key => [key, args[key]]));
    const data = await this._request('/v1/browse/catalog', { ...params, page, limit });
    return this._page(data, page);
  }

  async search(query) {
    const page = positive(query?.page ?? 1, 'page');
    const limit = Math.min(positive(query?.pageSize ?? 20, 'pageSize'), 50);
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const q = query.keyword.trim();
    if (!q) return [];
    return this._page(await this._request('/v1/browse/catalog', { page, limit, query_mode: 'fast_v3', q }), page).items;
  }

  async getDetail({ videoId }) {
    variantId(videoId, 'videoId');
    const data = await this._request(`/v1/catalog/${encodeURIComponent(videoId)}/detail`);
    if (data.id !== videoId) throw new Error(`${this.name} 未返回对应影片详情`);
    const seasons = array(data.seasons, this.name);
    const total = data.total_episode_count;
    return {
      ...this._video(data), overview: plain(data.description), country: plain(data.area),
      ...(Number.isSafeInteger(total) && total > 0 ? { childCount: total } : {}),
      groups: seasons.length ? seasons.map(item => ({
        id: variantId(item.id, 'season.id'), name: plain(item.season_label ?? item.title) || '选集',
      })) : [{ id: videoId, name: '选集' }],
    };
  }

  async getEpisodes(query) {
    variantId(query?.videoId, 'videoId');
    const variant = variantId(query?.groupId, 'groupId');
    const episodes = new Map();
    for (let offset = 0; ;) {
      const data = await this._request(`/v1/catalog/${encodeURIComponent(variant)}/episodes`, { limit: 48, offset });
      if (data.variant_id !== variant) throw new Error(`${this.name} 返回了不匹配的选集`);
      const batch = array(data.episodes, this.name), pagination = object(data.episode_pagination, this.name);
      if (pagination.offset !== offset || pagination.returned_count !== batch.length || typeof pagination.has_more !== 'boolean') throw new Error(`${this.name} 选集分页信息无效`);
      for (const item of batch) episodes.set(textId(item.id, 'episode.id'), item);
      if (!pagination.has_more) return Array.from(episodes, ([id, item]) => ({
        id, name: plain(item.title) || plain(item.key) || id,
        playId: JSON.stringify({ groupId: variant, episodeId: id, token: textId(item.token, 'episode.token') }),
      }));
      if (!batch.length) throw new Error(`${this.name} 选集页码未前进`);
      offset += batch.length;
      if (offset > 100000) throw new Error(`${this.name} 选集超过读取上限`);
    }
  }

  async resolve(query) {
    variantId(query?.videoId, 'videoId');
    const variant = variantId(optionalTextId(query?.groupId, 'groupId') ?? query.videoId, 'groupId');
    textId(query?.episodeId, 'episodeId');
    let selected;
    try { selected = object(JSON.parse(textId(query.playId, 'playId')), this.name); }
    catch (cause) { throw new Error(`${this.name} 播放数据无效，请重新加载选集`, { cause }); }
    const requestedQuality = optionalTextId(query.qualityId, 'qualityId');
    const selectedQuality = optionalTextId(selected.qualityId, 'line.qualityId');
    if (selected.groupId !== variant || selected.episodeId !== query.episodeId ||
      requestedQuality != null && selectedQuality != null && selectedQuality !== requestedQuality) {
      throw new Error(`${this.name} 播放数据与所选剧集或线路不匹配`);
    }
    const expiresAt = optionalTextId(query.expiresAt, 'expiresAt');
    const expired = expiresAt != null && !(Date.parse(expiresAt) > Date.now());
    if (isHttp(query.url) && !expired) {
      const url = textId(query.url, 'url');
      return expiresAt == null ? url : { url, expiresAt };
    }
    const deadline = Date.now() + 24000;
    let failed = false;
    const selectedUrl = optionalTextId(selected.url, 'line.url');
    if (requestedQuality != null && selectedUrl != null && !(expired && isHttp(selectedUrl))) {
      const url = await this._tryResolveLine(requestedQuality, selectedUrl, deadline);
      if (url) return url;
      failed = true;
    }

    const token = textId(selected.token, 'episode.token');
    const data = await this._request(`/v1/playback/resolve/${encodeURIComponent(token)}`, { view: 'compact' }, undefined, deadline);
    if (data.current_episode?.id != null && data.current_episode.id !== query.episodeId) throw new Error(`${this.name} 返回了不匹配的剧集`);
    const buckets = [[], [], []];
    for (const line of array(data.line_options, this.name)) {
      if (!line) continue;
      const direct = isDirectLine(line);
      if (direct || typeof line.url === 'string' && line.url.startsWith('resolve://')) buckets[line.minimum_user_level > 0 ? 2 : direct ? 1 : 0].push(line);
    }
    const ordered = buckets.flat();
    if (!ordered.length) throw new Error(`${this.name} 未返回播放线路`);
    const qualities = ordered.map(line => ({
      id: textId(line.id, 'line.id'), name: plain(line.label ?? line.provider_name) || '线路',
      playId: JSON.stringify({ groupId: variant, episodeId: query.episodeId, token, qualityId: line.id, url: line.url }),
    }));
    const qualityId = requestedQuality ?? qualities[0].id;
    const line = ordered.find(item => item.id === qualityId);
    if (!line) throw new Error(`${this.name} 未返回所选清晰度`);
    const url = failed ? '' : await this._tryResolveLine(qualityId, textId(line.url, 'line.url'), deadline);
    return { url, qualityId, qualities };
  }

  async _tryResolveLine(qualityId, url, deadline) {
    try { return await this._resolveLine(qualityId, url, deadline); }
    catch {
      requests.getStore()?.throwIfAborted();
      return '';
    }
  }

  async _resolveLine(qualityId, url, deadline) {
    if (isHttp(url)) return textId(url, 'line.url');
    if (!url.startsWith('resolve://') || !url.slice('resolve://'.length).trim()) throw new Error(`${this.name} 线路缺少解析票据`);
    const resolved = await this._request('/v1/playback/resolve-line', { view: 'compact' }, { ticket: url.slice('resolve://'.length) }, deadline);
    if (resolved.line?.id !== qualityId) throw new Error(`${this.name} 返回了不匹配的线路`);
    if (!isHttp(resolved.line.url)) throw new Error(`${this.name} 未返回有效播放地址`);
    return textId(resolved.line.url, 'line.url');
  }

  _page(data, page) {
    const pagination = object(data.pagination, this.name);
    if (pagination.page !== page || typeof pagination.has_more !== 'boolean' ||
      pagination.has_more && (!Number.isSafeInteger(pagination.next_page) || pagination.next_page <= page)) throw new Error(`${this.name} 列表分页信息无效`);
    return { items: this._videos(data.cards), nextCursor: pagination.has_more ? `p:${pagination.next_page}` : null };
  }

  _videos(items) { return array(items, this.name).filter(item => item && plain(item.title) && isVariant(item.id)).map(item => this._video(item)); }

  _video(item) {
    const tags = array(item.genres ?? [], this.name).map(plain);
    const kind = tags.find(tag => ['电影', '电视剧', '剧集'].includes(tag));
    return {
      id: variantId(item.id, 'video.id'), name: plain(item.title),
      ...(isHttp(item.poster_url) ? { poster: item.poster_url } : {}),
      ...(isHttp(item.carousel_url ?? item.backdrop_url) ? { backdrop: item.carousel_url ?? item.backdrop_url } : {}),
      ...(Number.isSafeInteger(item.year) && item.year > 0 ? { year: item.year } : {}),
      ...(item.remarks || item.episode_progress_text ? { updateInfo: plain(item.episode_progress_text ?? item.remarks) } : {}),
      tags, ...(kind ? { type: kind === '电影' ? 'movie' : 'tv' } : {}),
      people: [...array(item.directors ?? [], this.name).map(name => ({ name: plain(name), type: PERSON.director })), ...array(item.actors ?? [], this.name).map(name => ({ name: plain(name), type: PERSON.actor }))],
    };
  }

  _origin() {
    const url = new URL(this.config.serverUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(`${this.name} serverUrl 必须是 HTTP(S) 站点 origin`);
    return url.origin;
  }

  async _loadConfiguration() {
    const origin = this._origin();
    const html = (await this._send('GET', new URL('/', origin))).toString('utf8');
    let runtime = /["']([^"']*\/assets\/movie-card-runtime-[^"']+\.js)["']/.exec(html)?.[1];
    let base = `${origin}/`;
    if (!runtime) {
      const entry = /src=["']([^"']*\/assets\/main-[^"']+\.js)["']/.exec(html)?.[1];
      if (!entry) throw new Error(`${this.name} 页面未提供前端入口`);
      const entryUrl = new URL(entry, base);
      const main = (await this._send('GET', entryUrl)).toString('utf8');
      runtime = /["']([^"']*movie-card-runtime-[^"']+\.js)["']/.exec(main)?.[1];
      base = entryUrl.href;
    }
    if (!runtime) throw new Error(`${this.name} 未找到签名 runtime`);
    const source = (await this._send('GET', new URL(runtime, base))).toString('utf8');
    return frontendConfiguration(source, this.name);
  }

  async _request(path, params = {}, body, deadline = Date.now() + 25000) {
    const signal = requestSignal(remainingTime(deadline, this.name));
    if (!this._initialization) {
      const pending = requests.run(undefined, () => this._loadConfiguration());
      this._initialization = pending;
      pending.catch(() => { if (this._initialization === pending) this._initialization = undefined; });
    }
    const configuration = await waitFor(this._initialization, signal);
    const url = new URL(path, this._origin());
    for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
    const bytes = await this._send(body === undefined ? 'GET' : 'POST', url, body, configuration, remainingTime(deadline, this.name));
    requests.getStore()?.throwIfAborted();
    let data;
    try { data = object(JSON.parse(bytes.toString('utf8')), this.name); }
    catch (cause) { throw new Error(`${this.name} 接口返回了无效的 JSON`, { cause }); }
    if (data.statusCode >= 400) throw apiError(data.statusCode, data, this.name);
    return data;
  }

  async _send(method, address, body, configuration, timeoutMs = 25000) {
    const origin = this._origin();
    if (address.origin !== origin || address.username || address.password) throw new Error(`${this.name} 拒绝跨站请求`);
    const signal = requestSignal(timeoutMs);
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    let url = address, connectionRetries = 0;
    try {
      for (let redirects = 0; ; redirects++) {
        const headers = {
          ...Object.fromEntries(Object.entries(this.config.headers).filter(([name]) => name.toLowerCase() !== 'cookie')),
          Accept: configuration ? 'application/json' : '*/*', 'Accept-Encoding': 'gzip, deflate, br', Referer: `${origin}/`, Origin: origin,
        };
        if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(payload.length); }
        if (configuration) {
          const timestamp = String(Date.now()), nonce = randomBytes(16).toString('hex');
          Object.assign(headers, configuration.headers, {
            'x-ai-movie-timestamp': timestamp, 'x-ai-movie-nonce': nonce,
            'x-ai-movie-signature': createHmac('sha256', configuration.key).update([method, url.pathname + url.search, timestamp, nonce].join('\n')).digest('hex'),
          });
        }
        const response = await new Promise((resolve, reject) => {
          const request = (url.protocol === 'https:' ? https : http).request(url, { method, headers, signal, agent: false }, resolve);
          request.on('error', reject);
          request.end(payload);
        }).catch(error => {
          // Only retry GET before any response arrives; never replay playback POSTs.
          if (method === 'GET' && !signal.aborted && connectionRetries++ === 0 && ['ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(error.code)) return null;
          throw error;
        });
        if (!response) { redirects--; continue; }
        try {
          const status = response.statusCode ?? 0;
          if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
            const next = new URL(response.headers.location, url);
            if (method !== 'GET' || redirects >= 3 || next.origin !== origin || next.username || next.password) throw new Error(`${this.name} 不支持此重定向`);
            url = next;
            continue;
          }
          const chunks = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 16 * 1024 * 1024) throw new Error(`${this.name} 响应超过 16 MiB`);
            chunks.push(chunk);
          }
          const raw = Buffer.concat(chunks);
          const decoder = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[String(response.headers['content-encoding'])];
          const result = decoder ? decoder(raw, { maxOutputLength: 16 * 1024 * 1024 }) : raw;
          if (status < 200 || status >= 300) throw apiError(status, responseBody(result), this.name);
          return result;
        } finally { response.destroy(); }
      }
    } catch (error) {
      throw signal.aborted ? signal.reason : error;
    }
  }
}

const __psp_export = invocationMethods(DpdSource);

function responseBody(bytes) {
  const text = bytes.toString('utf8');
  try { return JSON.parse(text); } catch (_) { return { message: text }; }
}
function apiError(status, data, sourceName) {
  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message = plain(data?.message).slice(0, 512);
  return Object.assign(new Error(`${sourceName} 请求失败 HTTP ${status}${message ? `: ${message}` : ''}${code ? ` (${code})` : ''}`), { status, code });
}

function frontendConfiguration(source, sourceName) {
  const key = /["']x-ai-movie-signature["']\s*,\s*[\w$]+\s*=\s*["']([^"']+)["']/.exec(source)?.[1]?.trim();
  const bindings = Object.fromEntries([...source.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*["']([^"'\r\n]*)["']/g)].map(match => [match[1], match[2]]));
  const headers = {};
  for (const name of ['client-name', 'client-version', 'build-version', 'protocol-version']) {
    const header = `x-ai-movie-${name}`;
    const binding = new RegExp(`\\.set\\(["']${header}["']\\s*,\\s*([\\w$]+)\\)`).exec(source)?.[1];
    if (!binding || bindings[binding] == null) throw new Error(`${sourceName} 前端版本配置已变化`);
    headers[header] = bindings[binding];
  }
  if (!key) throw new Error(`${sourceName} 前端签名配置已变化`);
  return { key, headers };
}
function category(value, sourceName) { if (!CATEGORIES.some(([id]) => id === value)) throw new Error(`无效的 ${sourceName} categoryId`); return value; }
function array(value, sourceName) { if (!Array.isArray(value)) throw new Error(`${sourceName} 响应缺少数组`); return value; }
function object(value, sourceName) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${sourceName} 响应缺少对象`); return value; }
function textId(value, name) { if (typeof value !== 'string' || !value.trim() || value.length > 8192) throw new TypeError(`${name} 必须是非空字符串`); return value; }
function optionalTextId(value, name) { return value == null || typeof value === 'string' && !value.trim() ? undefined : textId(value, name); }
function isVariant(value) { return typeof value === 'string' && /^av_[A-Za-z0-9_-]+$/.test(value); }
function variantId(value, name) { if (!isVariant(value)) throw new TypeError(`${name} 必须是影片版本 ID`); return value; }
function plain(value) { return value == null ? '' : String(value).replace(/<[^>]*>/g, '').trim(); }
function positive(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须是正整数`); return value; }
function cursorPage(value, sourceName) { if (value == null) return 1; if (typeof value !== 'string' || !/^p:[1-9]\d*$/.test(value)) throw new Error(`无效的 ${sourceName} cursor`); return positive(Number(value.slice(2)), 'cursor'); }
function isHttp(value) { try { const url = new URL(value); return typeof value === 'string' && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; } }
function isDirectLine(line) { return isHttp(line.url) && line.resolve_required !== true && !['iframe', 'embed', 'player'].includes(line.url_kind); }
function remainingTime(deadline, sourceName) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw Object.assign(new Error(`${sourceName} 请求超时`), { code: 'DPD_REQUEST_TIMEOUT' });
  return remaining;
}
function requestSignal(timeoutMs) {
  const signal = AbortSignal.any([requests.getStore(), AbortSignal.timeout(timeoutMs)].filter(Boolean));
  signal.throwIfAborted();
  return signal;
}
function waitFor(promise, signal) {
  signal?.throwIfAborted();
  if (!signal) return promise;
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const signal = (name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1])?.signal ?? requests.getStore();
      signal?.throwIfAborted();
      return requests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}

;return __psp_export;
})();
const __psp_module3 = (() => {
'use strict';

// Invocation context follows nested helpers without storing mutable state on the source.
const { AsyncLocalStorage } = require('node:async_hooks');
const sourceRequests = new AsyncLocalStorage();
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const context = name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1];
      const signal = context?.signal ?? sourceRequests.getStore();
      signal?.throwIfAborted();
      return sourceRequests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}
function requestSignal(controller) {
  const signal = sourceRequests.getStore();
  signal?.throwIfAborted();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  return () => signal?.removeEventListener('abort', abort);
}

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { createHash, randomUUID } = require('node:crypto');

const API = '/api/mw-movie/anonymous/';
const SIGN_KEY = 'cb808529bae6b6be45ecfab29a4889bc';
const LAYOUT = Object.freeze({ grid: 'grid', portrait: 'portrait' });
const CONTENT = Object.freeze({ complete: 'complete', firstPage: 'firstPage' });
const PERSON = Object.freeze({ director: 'Director', actor: 'Actor' });
const HOME = [
  { key: 'homeBroadcastPageData', title: '正在热播', module: '3' },
  { key: 'homeNewMoviePageData', title: '最新电影', module: '2' },
  { key: 'newestTvPageData', title: '最新电视剧', module: '13' },
  { key: 'newestVarietyPageData', title: '最新综艺', module: '14' },
  { key: 'newestCartoonPageData', title: '最新动漫', module: '15' },
  { key: 'newestShortTvPageData', title: '最新短剧', module: '16' },
];
const RANKS = [
  { key: 'movieRank', title: '电影热榜' },
  { key: 'tvRank', title: '电视剧热榜' },
  { key: 'showRank', title: '综艺热榜' },
  { key: 'animRank', title: '动漫热榜' },
  { key: 'playletRank', title: '短剧热榜' },
];
const FILTERS = [
  ['id', 'typeList'], ['v_class', 'plotList'], ['area', 'districtList'],
  ['year', 'yearList'], ['lang', 'languageList'], ['filterStatus', 'serialList'],
];
const LIST_FIELDS = ['type1', 'type', 'v_class', 'area', 'year', 'lang', 'filterStatus', 'sort', 'sortBy'];

class IvdySource {
  id = 'ivdy';
  name = '爱看';
  config = {
    serverUrl: 'https://y2s52n7.com',
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36' },
  };
  _deviceId = randomUUID();
  _catalogRequest;

  async getCategories() {
    const { types, filters } = await this._catalog();
    return types
      .filter(item => item && !item.typeJumpurl && Number(item.typePid ?? 0) === 0)
      .map(item => ({ id: numericId(text(item.typeId), 'categoryId'), name: plain(item.typeName), filters: mapFilters(filters[text(item.typeId)], text(item.typeId)) }));
  }

  async getHome() {
    const banners = await this._banners();
    if (!banners.length) return [];
    const [home, ranks] = await withOptional(
      async () => requireObject(await this._request('v1/home/all/list', { clientType: '1', pageNum: '1' })),
      () => this._rankSections(),
    );
    const [hot, ...latest] = HOME.map(block => {
      const page = this._page(home[block.key], 1);
      return {
        id: block.key, title: block.title, type: LAYOUT.portrait,
        query: { url: `ivdy://home/${block.key}` }, items: page.items, contentType: CONTENT.firstPage, nextCursor: page.nextCursor,
      };
    });
    return [
      { id: 'banner', items: banners, contentType: CONTENT.complete },
      hot,
      ...ranks,
      ...latest,
    ];
  }

  async getVideos(query = {}) {
    const page = cursorPage(query.cursor);
    const pageSize = positiveInteger(query.pageSize ?? 20, 'pageSize');
    let args;
    if (query.url) {
      const origin = siteOrigin(this.config.serverUrl);
      const url = new URL(query.url, origin);
      if (url.protocol === 'ivdy:' && url.hostname === 'home' && !url.search && !url.hash) {
        return this._homePage(url.pathname.slice(1), page);
      }
      if (url.origin !== origin || url.pathname !== `${API}video/list` || url.username || url.password || url.hash) {
        throw new Error('无效的 ivdy 列表定位符');
      }
      args = Object.fromEntries(url.searchParams);
    } else {
      const categoryId = query.categoryId ?? 'home';
      if (categoryId === 'home') return this._homePage('homeBroadcastPageData', page);
      numericId(categoryId, 'categoryId');
      args = { ...query.filters, type1: categoryId, type: query.filters?.id };
    }
    const params = Object.fromEntries(LIST_FIELDS
      .filter(key => args[key] != null && args[key] !== '' && args[key] !== 'all')
      .map(key => [key, args[key]]));
    return this._page(await this._request('video/list', { ...params, pageNum: page, pageSize }), page);
  }

  async search(query) {
    const page = positiveInteger(query?.page ?? 1, 'page');
    const pageSize = positiveInteger(query?.pageSize ?? 20, 'pageSize');
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const keyword = query.keyword.trim();
    if (!keyword) return [];
    const data = await this._request('video/searchByWordPageable', { keyword, pageNum: page, pageSize, sourceCode: '1' });
    return this._videos(data.list);
  }

  async getDetail({ videoId }) {
    numericId(videoId, 'videoId');
    const data = requireObject(await this._request('video/detail', { id: videoId }));
    if (text(data.vodId) !== videoId || !plain(data.vodName)) throw new Error('ivdy 未返回对应视频详情');
    const episodes = requireList(data.episodeList).slice().sort((a, b) => Number(a.sort ?? 0) - Number(b.sort ?? 0)).map(item => ({
      id: numericId(text(item.nid), 'nid'), name: plain(item.name) || text(item.nid),
    }));
    const total = Number(data.vodTotal);
    return {
      ...this._video(data), overview: plain(data.vodContent ?? data.vodBlurb), country: plain(data.vodArea),
      ...(Number.isSafeInteger(total) && total > 0 ? { childCount: total } : {}),
      groups: [{ id: '-', name: '', episodes }],
    };
  }

  async getRecommendations({ videoId }) {
    numericId(videoId, 'videoId');
    return this._videos(await this._request('guess/like/video', { clientType: '1', vodId: videoId })).filter(item => item.id !== videoId);
  }

  async resolve(query) {
    numericId(query?.videoId, 'videoId');
    numericId(query?.episodeId, 'episodeId');
    const qualityId = optionalText(query.qualityId, 'qualityId');
    const data = requireObject(await this._request('v2/video/episode/url', { clientType: '1', id: query.videoId, nid: query.episodeId }));
    const headers = { 'User-Agent': this.config.headers?.['User-Agent'] ?? 'Mozilla/5.0', Referer: `${siteOrigin(this.config.serverUrl)}/` };
    const qualities = requireList(data.list).filter(item => isHttpUrl(item?.url))
      .sort((a, b) => Number(b.resolution) - Number(a.resolution)).map(item => ({
        id: numericId(text(item.resolution), 'resolution'), name: plain(item.resolutionName) || `${item.resolution}P`, url: item.url, headers,
      }));
    if (!qualities.length) throw new Error('ivdy 未返回播放地址');
    const selected = qualityId == null ? qualities[0] : qualities.find(item => item.id === qualityId);
    if (!selected) throw new Error('ivdy 未返回所选清晰度');
    return { url: selected.url, headers: selected.headers, qualityId: selected.id, qualities };
  }

  /** @returns {Promise<{ types: ReturnType<typeof requireList>, filters: Record<string, unknown> }>} */
  _catalog() {
    let pending = this._catalogRequest;
    if (!pending) {
      const controller = new AbortController();
      pending = { controller, consumers: 0 };
      this._catalogRequest = pending;
      pending.promise = sourceRequests.run(controller.signal, async () => {
        const requests = [this._request('get/filer/type'), this._request('v1/get/filer/list')];
        try {
          const [types, filters] = await Promise.all(requests);
          return { types: requireList(types), filters: requireObject(filters) };
        } catch (error) {
          controller.abort();
          await Promise.allSettled(requests);
          throw error;
        }
      }).finally(() => {
        if (this._catalogRequest === pending) this._catalogRequest = undefined;
      });
    }
    const signal = sourceRequests.getStore();
    signal?.throwIfAborted();
    pending.consumers++;
    let abortListener;
    return new Promise((resolve, reject) => {
      abortListener = () => reject(signal.reason);
      signal?.addEventListener('abort', abortListener, { once: true });
      pending.promise.then(resolve, reject);
    }).finally(async () => {
      // Each waiter releases only its own interest in the shared catalog.
      signal?.removeEventListener('abort', abortListener);
      if (--pending.consumers === 0) {
        if (this._catalogRequest === pending) this._catalogRequest = undefined;
        pending.controller.abort();
        await pending.promise.catch(() => { });
      }
    });
  }

  async _homePage(key, page) {
    const block = HOME.find(item => item.key === key);
    if (!block) throw new Error('无效的 ivdy 首页列表定位符');
    if (key === 'homeBroadcastPageData') {
      return this._page(await this._request('v1/movie/recommend', { clientType: '1', modules_type: '3', pageNum: page }), page);
    }
    const data = requireObject(await this._request('v1/home/all/list', { clientType: '1', modules_type: block.module, pageNum: page }));
    return this._page(data[key], page);
  }

  async _banners() {
    const data = await this._request('home/banner', { clientType: '1' });
    return requireList(data).filter(item => item && !Number(item.isAd) && item.videoData?.vodId && plain(item.videoData.vodName))
      .map(item => ({ ...this._video(item.videoData), ...(item.img ? { backdrop: this._image(item.img) } : {}) }));
  }

  async _rankSections() {
    const data = requireObject(await this._request('rank/all'));
    return RANKS.flatMap(block => {
      const items = this._videos(data[block.key] ?? []);
      return items.length ? [{ id: block.key, title: block.title, type: LAYOUT.portrait, items, contentType: CONTENT.complete }] : [];
    });
  }

  _page(data, requestedPage) {
    requireObject(data);
    const page = data.pageNum, totalPage = data.totalPage;
    if (!Number.isSafeInteger(page) || page < 1 || page !== requestedPage || !Number.isSafeInteger(totalPage) || totalPage < 0) {
      throw new Error('ivdy 响应缺少有效分页信息或页码未前进');
    }
    return { items: this._videos(data.list), nextCursor: page < totalPage ? `p:${page + 1}` : null };
  }

  _video(item) {
    const year = Number.parseInt(item.vodYear ?? item.vodPubdate, 10);
    const rating = Number(item.vodDoubanScore ?? item.vodScore);
    const duration = durationSeconds(item.vodDuration);
    const tags = names(item.vodClass);
    const category = plain(item.typeName || item.vodTypeName);
    return {
      id: numericId(text(item.vodId), 'vodId'), name: plain(item.vodName),
      ...(item.vodPic ? { poster: this._image(item.vodPic) } : {}),
      ...(item.vodPicSlide || item.bgImage ? { backdrop: this._image(item.vodPicSlide || item.bgImage) } : {}),
      updateInfo: plain(item.vodRemarks || item.vodVersion),
      ...(category ? { type: category } : {}),
      ...(Number.isSafeInteger(year) && year > 0 ? { year } : {}),
      ...(Number.isFinite(rating) && rating >= 0 ? { rating } : {}),
      ...(tags.length ? { tags } : {}), ...(duration != null ? { duration } : {}),
      people: [...names(item.vodDirector).map(name => ({ name, type: PERSON.director })), ...names(item.vodActor).map(name => ({ name, type: PERSON.actor }))],
    };
  }
  _videos(items) { return requireList(items).filter(item => item && !Number(item.isAd) && item.vodId && plain(item.vodName)).map(item => this._video(item)); }
  _image(value) { const url = new URL(value, siteOrigin(this.config.serverUrl)); return isHttpUrl(url.href) ? url.href : ''; }

  async _request(endpoint, args = {}) {
    const origin = siteOrigin(this.config.serverUrl);
    const url = new URL(API + endpoint, origin);
    for (const [key, value] of Object.entries(args)) if (value != null && value !== '') url.searchParams.set(key, text(value));
    const body = await requestBytes(url, destination => {
      const t = String(Date.now());
      const params = [...destination.searchParams].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${key}=${value}`).join('&');
      const plaintext = `${params ? params + '&' : ''}key=${SIGN_KEY}&t=${t}`;
      const sign = createHash('sha1').update(createHash('md5').update(plaintext).digest('hex')).digest('hex');
      return { ...this.config.headers, 'Content-Type': 'application/json', Referer: `${origin}/`, t, sign, deviceId: this._deviceId };
    });
    const response = requireObject(JSON.parse(body.toString('utf8')));
    if (response.code !== 200) throw new Error(plain(response.msg) || `ivdy 接口错误 ${text(response.code)}`);
    if (response.data == null) throw new Error('ivdy 响应缺少 data');
    return response.data;
  }
}

const __psp_export = invocationMethods(IvdySource);

function mapFilters(data, categoryId) {
  if (data == null) return [];
  requireObject(data);
  const movie = categoryId === '1';
  const groups = FILTERS.flatMap(([id, key]) => {
    // The website hides movie typeList because this endpoint ignores it.
    if (movie && id === 'id') return [];
    const items = requireList(data[key] ?? []);
    if (!items.length) return [];
    const valueKey = id === 'id' || id === 'filterStatus' ? 'itemValue' : 'itemText';
    return [{
      id, defaultValue: '', filters: [{ id: '', name: '全部' }, ...items.slice()
        .sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)).map(item => ({
          id: text(item[valueKey]), name: plain(item.itemText),
        }))]
    }];
  });
  return [...groups,
  { id: 'sort', defaultValue: '1', filters: [{ id: '1', name: movie ? '上映时间' : '最近更新' }, ...(!movie ? [{ id: '2', name: '添加时间' }] : []), { id: '3', name: '人气' }, { id: '4', name: '评分' }] },
  { id: 'sortBy', defaultValue: '1', filters: [{ id: '1', name: '降序' }, { id: '2', name: '升序' }] },
  ];
}
function durationSeconds(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const match = /^(?:(\d+)小时)?(?:(\d+)分(?:钟)?)?(?:(\d+)秒)?$/.exec(value.trim());
  if (!match || !match.slice(1).some(Boolean)) return undefined;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}
function names(value) { return plain(value).split(/[,，/]/).map(item => item.trim()).filter(Boolean); }
function plain(value) {
  return text(value).replace(/<[^>]*>/g, '').replace(/&#(x[\da-f]+|\d+);/gi, (match, code) => {
    const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  }).replace(/&(nbsp|amp|lt|gt|quot|apos);/g, (_, key) => ({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[key]).trim();
}
function text(value) { return value == null ? '' : String(value); }
function numericId(value, name) { if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new TypeError(`${name} 必须是正整数 ID 字符串`); return value; }
function optionalText(value, name) {
  if (value == null || typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} 必须是字符串`);
  return value;
}
function positiveInteger(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须是正整数`); return value; }
function requireList(value) { if (!Array.isArray(value)) throw new Error('ivdy 响应缺少数组'); return value; }
function requireObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('ivdy 响应缺少对象'); return value; }
function isHttpUrl(value) { try { const url = new URL(value); return typeof value === 'string' && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; } }
function siteOrigin(value) { if (!isHttpUrl(value)) throw new Error('ivdy serverUrl 必须是 HTTP(S) 站点地址'); return new URL(value).origin; }

async function requestBytes(address, headers) {
  let url = address;
  const controller = new AbortController();
  const unlink = requestSignal(controller);
  const timer = setTimeout(() => controller.abort(), 25_000);
  const maxBytes = 16 * 1024 * 1024;
  try {
    for (let redirects = 3; ; redirects--) {
      const client = url.protocol === 'https:' ? https : http;
      const response = await new Promise((resolve, reject) => {
        const request = client.request(url, { agent: false, signal: controller.signal, headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers(url) } }, resolve);
        request.on('error', reject);
        request.end();
      });
      try {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          const next = new URL(response.headers.location, url);
          if (!redirects || next.origin !== address.origin || next.username || next.password) throw new Error('ivdy 不支持此重定向');
          url = next;
          continue;
        }
        if (status < 200 || status >= 300) throw new Error(`ivdy 请求失败 HTTP ${status}`);
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > maxBytes) throw new Error('ivdy 响应超过 16 MB');
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const decompress = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[text(response.headers['content-encoding'])];
        return decompress ? decompress(body, { maxOutputLength: maxBytes }) : body;
      } finally { response.destroy(); }
    }
  } catch (error) {
    sourceRequests.getStore()?.throwIfAborted();
    throw error;
  } finally { clearTimeout(timer); unlink(); }
}

/**
 * @template T, U
 * @param {() => Promise<T>} main
 * @param {() => Promise<U[]>} optional
 * @returns {Promise<[T, U[]]>}
 */
async function withOptional(main, optional) {
  const controller = new AbortController();
  const unlink = requestSignal(controller);
  const run = action => sourceRequests.run(controller.signal, action);
  const extra = Promise.resolve().then(() => run(optional)).catch(error => {
    if (controller.signal.aborted || error?.name === 'AbortError') throw error;
    console.warn('Optional home rank request failed.');
    return [];
  });
  extra.catch(() => { });
  try {
    const value = await run(main);
    return [value, await extra];
  } catch (error) {
    controller.abort();
    await extra.catch(() => { });
    throw error;
  } finally { unlink(); }
}

function cursorPage(cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== 'string' || !/^p:[1-9]\d*$/.test(cursor)) throw new TypeError('Invalid numbered cursor');
  const page = Number(cursor.slice(2));
  if (!Number.isSafeInteger(page)) throw new TypeError('Invalid numbered cursor');
  return page;
}

;return __psp_export;
})();
const __psp_module4 = (() => {
'use strict';

// Invocation context follows nested helpers without storing mutable state on the source.
const { AsyncLocalStorage } = require('node:async_hooks');
const sourceRequests = new AsyncLocalStorage();
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const context = name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1];
      const signal = context?.signal ?? sourceRequests.getStore();
      signal?.throwIfAborted();
      return sourceRequests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}
function requestSignal(controller) {
  const signal = sourceRequests.getStore();
  signal?.throwIfAborted();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  return () => signal?.removeEventListener('abort', abort);
}

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { createHash, randomUUID, createCipheriv, createDecipheriv, createPublicKey, createPrivateKey, publicEncrypt, privateDecrypt, constants } = require('node:crypto');

const SECTION_TYPE = Object.freeze({ landscape: 'landscape', grid: 'grid' });
const CONTENT_TYPE = Object.freeze({ complete: 'complete', preview: 'preview' });

class GuaziSource {
  id = 'guazi';
  name = '瓜子';
  config = {
    serverUrl: DEFAULT_CONFIG.serverUrl, headers: {}, options: {},
  };
  _requestApi = createClient(this.config).request;

  async initialize() {
    const { serverUrl, request } = createClient(this.config);
    this.config.serverUrl = serverUrl;
    this._requestApi = request;
  }

  async getCategories() {
    const data = await this._requestApi('/App/Index/indexPid', { pid_type: '0' });
    return requireList(data).map(item => ({ id: text(item.pid), name: text(item.name) }));
  }

  async getHome() {
    const categoryId = category();
    // Independent catalog reads share the same login and invocation signal.
    // Keep both within a single timeout window and settle both before returning.
    const [hero, rows] = await Promise.allSettled([
      this._requestApi('/App/Ad/bannerInfo', { pid: categoryId }),
      this._getSections(categoryId),
    ]);
    sourceRequests.getStore()?.throwIfAborted();
    if (rows.status === 'rejected') throw rows.reason;
    if (hero.status === 'rejected') throw hero.reason;
    const banner = mapVideos(requireList(hero.value));
    if (!banner.length) return rows.value;
    return [
      { id: 'banner', type: 'banner', contentType: CONTENT_TYPE.complete, items: banner },
      ...rows.value,
    ];
  }

  async getVideos(query = {}) {
    const page = cursorPage(query.cursor);
    const pageSize = positiveInteger(query.pageSize ?? 20, 'pageSize');
    let videos;
    if (query.url != null) {
      const locator = new URL(query.url, this.config.serverUrl);
      const parts = locator.pathname.slice(1).split('/').map(decodeURIComponent);
      const collection = locator.hostname;
      if (locator.protocol === 'guazi:' && !locator.search && !locator.hash &&
        ((collection === 'hots' && parts.length === 2) || (collection === 'choice' && parts.length === 1))) {
        assertNoFilters(query.filters);
        const pid = positiveInteger(Number(parts[0]), '栏目 pid');
        const args = collection === 'hots' ? { show_id: requireId(parts[1], 'show_id'), pid } : { pid };
        if (page > 1) return { items: [], nextCursor: null };
        const route = collection === 'hots' ? '/App/IndexList/hotsList' : '/App/IndexList/choiceList';
        const data = await this._requestApi(route, args);
        // Both collection endpoints return the complete list in one response.
        const list = [...new Map(mapVideos(requireList(data)).map(video => [video.id, video])).values()];
        return { items: list, nextCursor: null };
      } else if (locator.origin === new URL(this.config.serverUrl).origin &&
        locator.pathname === '/App/IndexList/indexList' && !locator.hash) {
        const filters = { ...Object.fromEntries(locator.searchParams), ...query.filters };
        const tid = requireId(filters.tid, 'tid');
        delete filters.tid;
        for (const key of Object.keys(filters)) {
          if (!['area', 'sub', 'year', 'sort'].includes(key) || typeof filters[key] !== 'string') {
            throw new Error(`不支持的筛选条件：${key}`);
          }
        }
        const data = await this._requestApi(locator.pathname, {
          tid, area: filters.area || '0', sub: filters.sub || '0',
          year: filters.year || '0', sort: filters.sort || 'd_id',
          page: String(page), pageSize: String(pageSize),
        });
        const currentPage = positiveInteger(Number(data.page), '上游 page');
        const currentSize = positiveInteger(Number(data.pageSize), '上游 pageSize');
        const total = Number(data.total);
        if (!Number.isSafeInteger(total) || total < 0 || currentPage !== page) {
          throw new Error('瓜子返回了无效的分页信息');
        }
        return { items: mapVideos(requireList(data)), nextCursor: currentPage * currentSize < total ? `p:${currentPage + 1}` : null };
      } else {
        throw new Error('不支持的瓜子列表定位符');
      }
    } else {
      assertNoFilters(query.filters);
      const sections = await this._getSections(category(query.categoryId));
      videos = [...new Map(sections.flatMap(section => section.items).map(video => [video.id, video])).values()];
    }
    const start = (page - 1) * pageSize;
    return { items: videos.slice(start, start + pageSize), nextCursor: start + pageSize < videos.length ? `p:${page + 1}` : null };
  }

  async search(query) {
    const page = positiveInteger(query?.page ?? 1, 'page');
    const pageSize = positiveInteger(query?.pageSize ?? 20, 'pageSize');
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const keyword = query.keyword.trim();
    if (!keyword) return [];
    const data = await this._requestApi('/App/Index/findMoreVod', {
      keywords: keyword, ns: '', nt: unixSeconds(), order_val: '1',
    });
    const start = (page - 1) * pageSize;
    return mapVideos(requireList(data)).slice(start, start + pageSize);
  }

  async getDetail({ videoId }) {
    requireId(videoId, 'videoId');
    const time = unixSeconds();
    const data = await this._requestApi('/App/IndexPlay/playInfo', {
      vod_id: videoId, mobile_time: time, mobile_key: hash(`${time}eBWx1#h3@7`, 'md5'),
    });
    const vod = data.vodInfo;
    if (!vod?.vod_name) throw new Error(`未取得视频详情：${videoId}`);
    const total = Number(vod.vod_total);
    const tags = asList(vod.videoTag ?? data.videoTag).map(item => text(item?.name ?? item)).filter(Boolean);
    const kind = tags.find(tag => ['电影', '电视剧', '剧集'].includes(tag));
    return {
      ...mapVideo({ ...vod, vod_id: videoId }),
      overview: text(vod.vod_use_content || vod.vod_content), country: text(vod.vod_area),
      tags, ...(kind ? { type: kind === '电影' ? 'movie' : 'tv' } : {}),
      people: [...splitPeople(vod.vod_director, 'Director'), ...splitPeople(vod.vod_actor, 'Actor')],
      ...(Number.isSafeInteger(total) && total > 0 ? { childCount: total } : {}),
      similarVideos: mapVideos(data.recommendVod),
    };
  }


  async getEpisodes(query) {
    requireId(query?.videoId, 'videoId');
    const data = await this._requestApi('/App/Resource/Vurl/show', { vod_d_id: query.videoId, vurl_cloud_id: '2' });
    return requireList(data).flatMap((item, index) => {
      const id = text(item?.id);
      if (!id) return [];
      const qualities = Object.entries(asRecord(item?.play))
        .filter(([, value]) => text(value?.param).trim())
        .sort(([a], [b]) => Number(b) - Number(a))
        .map(([resolution]) => ({ id: resolution, name: `${resolution}P`, playId: id }));
      return [{
        id, name: text(item.title) || `第 ${index + 1} 集`, playId: id,
        ...(qualities.length ? { qualities } : {})
      }];
    });
  }

  async resolve(query) {
    requireId(query?.videoId, 'videoId');
    requireId(query?.episodeId, 'episodeId');
    const playId = optionalText(query.playId, 'playId');
    const qualityId = optionalText(query.qualityId, 'qualityId');
    const expiresAt = optionalText(query.expiresAt, 'expiresAt');
    if (playId != null && playId !== query.episodeId) throw new Error('播放标识与剧集 ID 不匹配');
    if (isHttpUrl(query.url) && (expiresAt == null || Date.parse(expiresAt) > Date.now())) {
      const url = text(query.url);
      return expiresAt == null ? url : { url, expiresAt };
    }
    const data = await this._requestApi('/App/Resource/Vod/vurlDetail', { vurl_id: query.episodeId });
    const qualities = requireList(data).filter(item => isHttpUrl(item?.url)).map(item => ({
      id: requireId(text(item.resolution), '上游 resolution'),
      name: text(item.name) || `${item.resolution}P`, url: text(item.url),
    })).sort((a, b) => Number(b.id) - Number(a.id));
    const selected = qualityId != null ? qualities.find(item => item.id === qualityId) : qualities[0];
    if (!selected) throw new Error(qualityId != null ? `清晰度 ${qualityId} 当前不可用` : '播放地址为空');

    return qualities.length === 1 ? selected.url : { url: selected.url, qualityId: selected.id, qualities };
  }

  async _getSections(categoryId) {
    const data = await this._requestApi('/App/IndexList/index', { pid: categoryId });
    return requireList(data).map(block => {
      const id = `section-${hash(JSON.stringify([block.pid ?? categoryId, block.type, block.parent_id ?? ''])).slice(0, 20)}`;
      const showId = text(block.show_id).trim();
      const pid = Number(block.pid ?? categoryId);
      let url;
      if (text(block.p_type) === '2' && Number.isSafeInteger(pid) && pid > 0) {
        if (showId) {
          url = `guazi://hots/${pid}/${encodeURIComponent(showId)}`;
        } else if (categoryId === '1' && pid === 1 && text(block.parent_id) === '24') {
          // This home group matches the channel's choice list.
          url = `guazi://choice/${pid}`;
        }
      }
      return {
        id, title: text(block.type), type: block.parent_id == null ? SECTION_TYPE.grid : SECTION_TYPE.landscape,
        ...(url ? { query: { url } } : {}),
        items: mapVideos(requireList(block)), contentType: url ? CONTENT_TYPE.preview : CONTENT_TYPE.complete,
      };
    });
  }
}

const __psp_export = invocationMethods(GuaziSource);

function category(value) { return value == null ? '1' : requireId(value, 'categoryId'); }

function assertNoFilters(filters) {
  if (filters != null && Object.keys(filters).length) throw new Error('分类推荐集合不支持筛选');
}

function requireId(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} 必须是非空字符串`);
  return value;
}

function optionalText(value, name) {
  if (value == null || typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} 必须是字符串`);
  return value;
}

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须是正整数`);
  return value;
}

function requireList(data) {
  const list = data?.list;
  if (!Array.isArray(list)) throw new Error('瓜子响应缺少 list 数组');
  return list;
}

function mapVideos(value) {
  return asList(value).filter(item => item?.zt_id == null && text(item?.vod_id).trim())
    .map(mapVideo).filter(video => video.name.trim());
}

function mapVideo(item) {
  const poster = text(item.c_pic || item.vod_pic || item.slide_pic);
  const updateInfo = text(item.new_continue || item.banner_content);
  const rating = item.vod_douban_score || item.vod_scroe;
  // 列表通常是年份，详情可能是完整上映日期。
  const year = /^(\d{4})(?:\.0+|年|[-/]\d{1,2}[-/]\d{1,2})?$/.exec(text(item.vod_year).trim())?.[1];
  return {
    id: text(item.vod_id), name: text(item.c_name || item.vod_name || item.target_name || item.banner_content),
    ...(poster ? { poster } : {}),
    ...(updateInfo ? { updateInfo } : {}),
    ...(rating != null && rating !== '' && Number.isFinite(Number(rating)) ? { rating: Number(rating) } : {}),
    ...(Number(year) > 0 ? { year: Number(year) } : {}),
  };
}

function splitPeople(value, type) {
  return text(value).split(',').map(name => name.trim()).filter(Boolean).map(name => ({ name, type }));
}

function isHttpUrl(value) {
  try { return typeof value === 'string' && ['https:', 'http:'].includes(new URL(value).protocol); }
  catch { return false; }
}

function text(value) { return value == null ? '' : String(value); }

function asList(value) { return Array.isArray(value) ? value : []; }

function asRecord(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }

function readAuth(value) {
  const data = asRecord(value);
  if (typeof data.accessToken !== 'string' || !data.accessToken ||
    typeof data.deviceId !== 'string' || !data.deviceId || !Number.isFinite(Number(data.expiresAt))) return null;
  return { accessToken: data.accessToken, deviceId: data.deviceId, expiresAt: Number(data.expiresAt) };
}

function missingFile(error) { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }
function unixSeconds() { return Math.floor(Date.now() / 1000); }

function hash(value, algorithm = 'sha256') { return createHash(algorithm).update(value).digest('hex'); }

const DEFAULT_CONFIG = {
  serverUrl: 'https://jk.g6tjqpb6.com',
  publicKey:
    'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCWJafJAdhTPWMrNpbmlk672o06smRwxe1LoHjy2XbLRaKIXfQJWgJTBhLH4qUIPMmpnIKQYqjMLTrJhwG5Bwsd3/15YHdL7eWad7lpomF5doOQmmexK2+gSBHmCOhXeumhrOD63vx8ERepxR6UCxTi5b5fZmqMdbLk45IW39mn6wIDAQAB',
  privateKey:
    'MIICXQIBAAKBgQCM+iJdCeYFydG3DiFG0Ajr6IS0NENW1Bb2MSwrUdvLiI7nXHG+zZZuyqewVUPUPQRdEvhSMCyTKjjX9QajRJ1Uv+xVnsOmxEQQIhAIUa1dsXsN30nLGA+VuNHF7J1SE+Vh/46duR/0Q+Iq+3esSYlb3/PdN4wgK5ab+jKeR0JA2wIDAQABAoGAbst/CkPnRZFRgl5WhMKm4FDDSqTwb2MMELygjAMvjIxsUyRyOJR2r+gRViIMxtaVgViRVHaL8bTzK7ZkWxhn1LEM7RpWB1zjKFvXxE+dzxPrYY/Qw7dobzAAMyQhZ2+7PTO/plUYOxNgZPUzsvcoI44M3HRy1yFxGbF9z9LiMDECQQDTs5eXJnjEN1JmqbBotFw0III0/se/r0oDv4AvJdbxl64t64dZI2tS3BO7NL3OAOzf+WL14Pf2uADFDZz9kzHPAkEAqnn7TBlZXc6L70TnCaggMAN9C+2Iuik2Q2dePfTBI9IyJiC54k4G66iT+kQ5F6T4MGWf6jb7xUuUTk6AHck/NQJBALk+5oAh7v0rt5QUGkSUxjXq2GUNKLbn6Ok8sisPfnVrF8Qg3A+4+ZnI8A8ZSJkxoBUgwWKMWA5w1mOX1O7i1WsCQHV0qgHajUomnx9x18U9gz/Rh3yKYmPxNSPnunTxh4kIr+i5L5mOrRH9CkeqbbOuxBmES1PyIjHjSwFQ8NCU8ekCQQCwb4PirUbcqeHbjN0Nv6vm5pqsgJ29GhA9qiy2l+1Wb637STe9L2mEt7ImUd9FGy7k3Nnsn5eou/t2SV3OkGaU',
  headers: {
    version: '2026021101',
    'api-ver': '3.0.4.0',
    packagename: 'com.jfm202203',
    code: 'BGZ0888',
    ver: '3.0.4.0',
    deviceid: '',
    ip: '',
    lang: 'zh_cn',
    'User-Agent': 'DigitalMemory/1 CFNetwork/3826.400.120 Darwin/24.3.0',
    'Content-Type': 'application/json',
  },
}

const REQUEST_KEY = createPublicKey(`-----BEGIN PUBLIC KEY-----\n${DEFAULT_CONFIG.publicKey}\n-----END PUBLIC KEY-----`);
const RESPONSE_KEY = createPrivateKey(`-----BEGIN RSA PRIVATE KEY-----\n${DEFAULT_CONFIG.privateKey}\n-----END RSA PRIVATE KEY-----`);
const AES_KEYS = { key: 'aaaabbbbccccdddd', iv: '1111222233334444' };

function createClient(options = {}) {
  const address = new URL(options.serverUrl ?? DEFAULT_CONFIG.serverUrl);
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password ||
    address.pathname !== '/' || address.search || address.hash) {
    throw new Error('serverUrl 必须是 HTTP(S) 站点地址');
  }
  const serverUrl = address.origin;
  const headers = { ...DEFAULT_CONFIG.headers, ...options.headers };
  const configuredRoot = options.options?.storageRoot;
  if (configuredRoot != null && typeof configuredRoot !== 'string') throw new TypeError('storageRoot 必须是字符串');
  const storageRoot = configuredRoot ?? path.join(os.tmpdir(), 'panplayer-guazi', hash(address.origin));
  const storageFile = path.join(storageRoot, 'auth.json');
  let auth = readAuth(options.options?.auth);
  let authLoaded = false;

  let pendingLogin = null;
  return { serverUrl, request: requestApi };

  async function ensureAuth() {
    if (auth && auth.expiresAt > Date.now()) return auth;
    if (!authLoaded) {
      fs.mkdirSync(storageRoot, { recursive: true });
      try { auth ??= readAuth(JSON.parse(fs.readFileSync(storageFile, 'utf8'))); }
      catch (error) { if (!missingFile(error) && !(error instanceof SyntaxError)) throw error; }
      authLoaded = true;
    }
    if (auth && auth.expiresAt > Date.now()) return auth;

    if (!pendingLogin) pendingLogin = sourceRequests.run(undefined, registerDevice).finally(() => { pendingLogin = null; });
    return waitForRequest(pendingLogin);
  }
  async function registerDevice() {
    const deviceId = randomUUID();
    const data = await requestApi('/App/Authentication/Device/signUp', {
      old_key: deviceId, new_key: deviceId, t: unixSeconds(), k: 'hyfr6iyPZMZfJFEc',
    }, { accessToken: '', deviceId: '' });
    if (!data.token) throw new Error(`匿名登录失败（code=${text(data.code)}, msg=${text(data.msg)}）`);
    const next = { accessToken: text(data.token), deviceId, expiresAt: Date.now() + 86_400_000 };
    const temporary = `${storageFile}.tmp-${randomUUID()}`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, storageFile);
    } finally {
      try { fs.unlinkSync(temporary); } catch (error) { if (!missingFile(error)) throw error; }
    }
    auth = next;
    return next;
  }

  async function requestApi(target, args = {}, credentials) {
    const url = new URL(target, `${serverUrl}/`);
    if (url.origin !== serverUrl) throw new Error('禁止向其他站点发送瓜子签名请求');
    const current = credentials || await ensureAuth();
    const body = JSON.stringify(encryptRequestBody({ ...args, ...Object.fromEntries(url.searchParams) }, current.accessToken));
    const bytes = await requestBytes(url.href, {
      method: 'POST', headers: { ...headers, deviceid: current.deviceId }, body,
    });
    const envelope = JSON.parse(bytes.toString('utf8'));
    const encrypted = envelope?.data;
    if (!encrypted?.keys || !encrypted?.response_key) {
      throw new Error(`${url.pathname} 返回了无效加密包（code=${text(envelope?.code)}, msg=${text(envelope?.msg)}）`);
    }
    const keys = JSON.parse(rsaDecrypt(encrypted.keys));
    const cipher = createDecipheriv(`aes-${Buffer.byteLength(keys.key) * 8}-cbc`, Buffer.from(keys.key), Buffer.from(keys.iv));
    const data = JSON.parse(Buffer.concat([cipher.update(Buffer.from(encrypted.response_key, 'hex')), cipher.final()]).toString('utf8'));
    if (Array.isArray(data)) return { list: data };
    if (!data || typeof data !== 'object') throw new Error('瓜子返回了无效的业务数据');
    return data;
  }
}

function encryptRequestBody(args, token) {
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(AES_KEYS.key), Buffer.from(AES_KEYS.iv));
  const body = {
    token_id: '', token, phone_type: '2',
    request_key: Buffer.concat([cipher.update(JSON.stringify(args), 'utf8'), cipher.final()]).toString('hex'),
    app_id: '1', time: unixSeconds(),
    keys: publicEncrypt({ key: REQUEST_KEY, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(JSON.stringify(AES_KEYS))).toString('base64'),
  };
  const source = Object.entries(body).map(([key, value]) => `${key}=${value}`).join(',');
  return { ...body, signature: hash(`${source}*&ffddffujhjhgvdvdvdz4Y!s!2br`, 'md5').toUpperCase(), ad_version: 1 };
}

function rsaDecrypt(value) {
  try {
    const block = privateDecrypt({ key: RESPONSE_KEY, padding: constants.RSA_NO_PADDING }, Buffer.from(value, 'base64'));
    const separator = block.indexOf(0, 2);
    if (block[0] !== 0 || block[1] !== 2 || separator < 10 || separator === block.length - 1) throw new Error('Invalid RSA block');
    return block.subarray(separator + 1).toString('utf8');
  } catch { throw new Error('RSA 响应解密失败'); }
}

// These POST endpoints only read catalog data. Never replay device
// registration, playback resolution, redirects or an interrupted response.
const retryableCatalogReads = new Set([
  '/App/Ad/bannerInfo', '/App/Index/indexPid', '/App/IndexList/index',
  '/App/IndexPlay/playInfo', '/App/Resource/Vurl/show', '/App/Index/findMoreVod',
]);

async function requestBytes(address, options) {
  let url = new URL(address);
  const controller = new AbortController();
  const unlink = requestSignal(controller);
  const timer = setTimeout(() => controller.abort(), 30_000);
  const maxBytes = 16 * 1024 * 1024;
  try {
    for (let redirects = 5; ; redirects--) {
      const client = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
      if (!client) throw new Error(`Unsupported guazi protocol: ${url.protocol}`);
      const send = (firstRead) => new Promise((resolve, reject) => {
        const request = client.request(url, {
          method: options.method, agent: false, signal: controller.signal,
          headers: { 'accept-encoding': 'gzip, deflate, br', ...options.headers },
        }, response => {
          clearTimeout(headerTimer);
          resolve(response);
        });
        const headerTimer = firstRead ? setTimeout(() => {
          // Only this socket expires. Both attempts share the original
          // cancellation signal and 30-second overall deadline.
          request.destroy();
          resolve(null);
        }, 8_000) : undefined;
        request.once('error', error => {
          clearTimeout(headerTimer);
          reject(error);
        });
        request.end(options.body);
      });
      const canRetry = redirects === 5 && retryableCatalogReads.has(url.pathname);
      let response;
      try {
        response = await send(canRetry);
      } catch (error) {
        if (!canRetry || !['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(error.code)) throw error;
      }
      if (!response || (canRetry && [502, 503, 504].includes(response.statusCode))) {
        response?.destroy();
        controller.signal.throwIfAborted();
        response = await send(false);
      }
      try {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          const next = new URL(response.headers.location, url);
          if (!redirects) throw new Error('guazi 重定向次数过多');
          if (next.origin !== url.origin) throw new Error('guazi 禁止跨站重定向携带登录凭证');
          if (status === 303 && options.method !== 'GET') throw new Error('guazi 不支持更改签名请求方法的重定向');
          url = next;
          continue;
        }
        if (status < 200 || status >= 300) throw new Error(`guazi request failed with HTTP ${status}`);
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > maxBytes) throw new Error('guazi response exceeds 16 MB.');
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const decompress = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[text(response.headers['content-encoding'])];
        return decompress ? decompress(body, { maxOutputLength: maxBytes }) : body;
      } finally { response.destroy(); }
    }
  } catch (error) {
    if (sourceRequests.getStore()?.aborted) throw sourceRequests.getStore().reason;
    if (controller.signal.aborted) throw new Error('guazi request timed out.');
    throw error;
  } finally { clearTimeout(timer); unlink(); }
}


function waitForRequest(promise) {
  const signal = sourceRequests.getStore();
  if (!signal) return promise;
  signal.throwIfAborted();
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}

function cursorPage(cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== 'string' || !/^p:[1-9]\d*$/.test(cursor)) throw new TypeError('Invalid numbered cursor');
  const page = Number(cursor.slice(2));
  if (!Number.isSafeInteger(page)) throw new TypeError('Invalid numbered cursor');
  return page;
}

;return __psp_export;
})();
const __psp_module5 = (() => {
'use strict';

// Invocation context follows nested helpers without storing mutable state on the source.
const { AsyncLocalStorage } = require('node:async_hooks');
const sourceRequests = new AsyncLocalStorage();
/** @template T @param {T} Source @returns {T} */
function invocationMethods(Source) {
  for (const name of Object.getOwnPropertyNames(Source.prototype)) {
    if (!/^(get|search$|resolve$|initialize$)/.test(name)) continue;
    const method = Source.prototype[name];
    Source.prototype[name] = function (...args) {
      const context = name === 'getCategories' || name === 'getHome' || name === 'initialize' ? args[0] : args[1];
      const signal = context?.signal ?? sourceRequests.getStore();
      signal?.throwIfAborted();
      return sourceRequests.run(signal, () => method.apply(this, args));
    };
  }
  return Source;
}
function requestSignal(controller) {
  const signal = sourceRequests.getStore();
  signal?.throwIfAborted();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  return () => signal?.removeEventListener('abort', abort);
}

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');
const { createHash, createHmac, createDecipheriv, randomUUID, randomBytes } = require('node:crypto');

const HEADERS = {
  appId: 'kkdy', appVersion: '2.5.14', os: 'webapp', channelId: 'c1', package: 'kkapp06.com', st: '2',
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
};
const LAYOUT = Object.freeze({ grid: 'grid', landscape: 'landscape', portrait: 'portrait' });
const CONTENT = Object.freeze({ complete: 'complete', preview: 'preview', firstPage: 'firstPage' });
const PERSON = Object.freeze({ director: 'Director', actor: 'Actor' });
const VIDEO_BLOCKS = ['section', 'section2', 'section5', 'netflix'];
const LIST_ROUTES = {
  '/channel/list': ['/vod/channel/list.capi', 'cache'],
  '/specialTopic/vods': ['/v2/vod/specialTopic/vods.capi', 'cache'],
  '/vod/timeline': ['/vod/timeline.capi', 'cache'],
  '/vod/listForLogic': ['/vod/block/list.capi', 'logic'],
};

class KekeSource {
  id = 'keke';
  name = '可可影视';
  config = {
    serverUrl: 'https://a.kkapp06.com', headers: { ...HEADERS }, options: {},
  };
  // The host supplies the isolated storage root before initialize().
  /** @type {ReturnType<typeof createClient>} */
  _client;

  async initialize() {
    this._client = createClient(this.config);
    await this._client.initialize();
  }

  async getCategories() {
    const config = this._client.configuration;
    return requireList(config.vodTabs).filter(tab => !Number(tab.isAdult) && text(tab.channelId) !== '0').map(tab => ({
      id: requireId(text(tab.channelId), 'channelId'), name: text(tab.text), filters: categoryFilters(config, text(tab.channelId)),
    }));
  }

  async getFilters({ categoryId }) {
    return categoryFilters(this._client.configuration, categoryId ?? '0');
  }

  async getHome() {
    const data = await this._categoryData('0');
    const banners = this._mapVideos(data.banners?.data ?? []);
    const sections = [];
    if (banners.length) sections.push({ id: 'banner', type: 'banner', items: banners, contentType: CONTENT.complete });
    for (const [index, block] of requireList(data.blocks).entries()) {
      if (!VIDEO_BLOCKS.includes(block?._vod)) continue;
      const items = this._mapVideos(block.data);
      if (!items.length) continue;
      const title = [block.header?.title, block.header?.dayText].filter(Boolean).join(' ');
      const url = listRoute(block.header?.url)?.url;
      sections.push({
        id: `section-${hash(JSON.stringify(['0', block._vod, title, block.header?.url, index])).slice(0, 16)}`,
        title, type: block._vod === 'section' ? LAYOUT.landscape : block.cols === 3 ? LAYOUT.grid : LAYOUT.portrait,
        items, contentType: url ? CONTENT.preview : CONTENT.complete, ...(url ? { query: { url } } : {}),
      });
    }
    return sections;
  }

  async getVideos(query = {}) {
    const pageSize = positiveInteger(query.pageSize ?? 20, 'pageSize');
    if (query.url) {
      const route = listRoute(query.url, this.config.serverUrl, this._client.origins);
      if (!route) throw new Error('不支持的可可列表地址');
      return this._getPage(route, query.cursor);
    }
    const categoryId = query.categoryId ?? '0';
    if (categoryId !== '0' && categoryId !== '1000') {
      const filters = categoryFilters(this._client.configuration, categoryId);
      const args = Object.fromEntries(filters.map(group => [group.id, query.filters?.[group.id] ?? group.defaultValue ?? '']));
      return this._getPage({ target: '/vod/channel/list.capi', service: 'cache', args: { ...args, ...query.filters, channelId: categoryId } }, query.cursor);
    }
    const data = await this._categoryData(categoryId);
    const videos = this._mapVideos([...(data.banners?.data ?? []), ...requireList(data.blocks)
      .filter(block => VIDEO_BLOCKS.includes(block?._vod))
      .flatMap(block => Array.isArray(block?.data) ? block.data : [])]);
    const list = [...new Map(videos.map(video => [video.id, video])).values()];
    const page = cursorPage(query.cursor);
    const start = (page - 1) * pageSize;
    return { items: list.slice(start, start + pageSize), nextCursor: start + pageSize < list.length ? `p:${page + 1}` : null };
  }

  async search(query) {
    const page = positiveInteger(query?.page ?? 1, 'page');
    positiveInteger(query?.pageSize ?? 20, 'pageSize');
    if (typeof query?.keyword !== 'string') throw new TypeError('keyword 必须是字符串');
    const keyword = query.keyword.trim();
    if (!keyword) return [];
    const route = { target: '/vod/search/query', service: 'logic', args: { k: keyword, type: '1', channelId: '0' } };
    let cursor = null;
    for (let current = 1; current <= page; current++) {
      const result = await this._getPage(route, cursor);
      if (current === page) return result.items;
      cursor = result.nextCursor;
      if (cursor === null) return [];
    }
    return [];
  }

  async getDetail({ videoId }) {
    requireId(videoId, 'videoId');
    const data = requireObject(await this._client.request('/v2/vod/detail.capi', { vodId: videoId }));
    if (!plain(data.title)) throw new Error('可可未返回视频详情');
    const groups = data.playSources == null ? undefined : requireList(data.playSources).map(source => ({
      id: JSON.stringify([requireId(text(source.siteId), 'siteId'), requireId(text(source.episodeVodId), 'episodeVodId')]),
      name: plain(source.name) || '正片',
      ...(Array.isArray(source.list) && (source.total == null || Number(source.total) <= source.list.length)
        ? { episodes: this._mapEpisodes(source.list, text(source.siteId)) } : {}),
    }));
    const total = Number(data.total ?? Math.max(0, ...(data.playSources ?? []).map(source => Number(source.total) || 0)));
    return {
      ...this._mapVideo(data), id: videoId, overview: plain(data.summary), country: names(data.area).join(' / '),
      ...(groups == null ? {} : { groups }), ...(Number.isSafeInteger(total) && total > 0 ? { childCount: total } : {}),
    };
  }

  async getEpisodes(query) {
    requireId(query?.videoId, 'videoId');
    const [siteId, episodeVodId] = playbackGroup(query?.groupId);
    if (query.url != null) throw new Error('可可选集使用 groupId');
    const data = await this._client.request('/v2/vod/episodes.capi', { vodId: query.videoId, siteId, episodeVodId });
    return this._mapEpisodes(data, siteId);
  }

  async getRecommendations({ videoId }) {
    requireId(videoId, 'videoId');
    const data = await this._client.request('/vod/block/streamViews.capi', { vodId: videoId });
    return this._mapVideos(requireList(data.blocks).flatMap(block => Array.isArray(block?.data) ? block.data : []))
      .filter(video => video.id !== videoId);
  }

  async resolve(query) {
    requireId(query?.videoId, 'videoId');
    requireId(query?.episodeId, 'episodeId');
    const [siteId] = playbackGroup(query?.groupId);
    const qualityId = optionalText(query.qualityId, 'qualityId');
    const expiresAt = optionalText(query.expiresAt, 'expiresAt');
    if (isHttpUrl(query.url) && (expiresAt == null || Date.parse(expiresAt) > Date.now())) {
      const url = text(query.url);
      return expiresAt == null ? url : { url, expiresAt };
    }
    const episodes = await this.getEpisodes({ videoId: query.videoId, groupId: query.groupId });
    const episode = episodes.find(item => item.id === query.episodeId);
    if (!episode) throw new Error('可可剧集不存在');
    let qualities = episode.qualities;
    if (!qualities?.length) {
      const data = await this._client.request('/vod/episodePlayUrl', { vodId: query.videoId, siteId, episodeId: query.episodeId }, 'logic');
      qualities = playbackQualities(data, this._client.playbackHeaders(siteId));
    }
    if (!qualities?.length) throw new Error('可可未返回播放地址');
    const selected = qualityId == null ? qualities[0] : qualities.find(item => item.id === qualityId);
    if (!selected) throw new Error('可可所选播放版本不可用');
    return { url: selected.url, ...(selected.headers ? { headers: selected.headers } : {}), qualityId: selected.id, qualities };
  }

  async _categoryData(categoryId) {
    if (categoryId == null || categoryId === '0') return this._client.request('/v5/vod/home.capi');
    if (categoryId === '1000') return this._client.request('/v5/vod/copyrightVods.capi', { type: 'netflix' }, 'logic');
    return this._client.request('/v4/vod/channel/topicListView.capi', { channelId: categoryId });
  }

  async _getPage({ target, service, args }, cursor) {
    if (cursor != null && typeof cursor !== 'string') throw new TypeError('Invalid native cursor');
    const next = cursor ?? 'page=1';
    const data = requireObject(await this._client.request(target, { ...args, next }, service));
    if (!Object.hasOwn(data, 'next') || (data.next != null && typeof data.next !== 'string')) throw new Error('可可响应缺少有效的 next 分页信息');
    if (data.next && data.next === next) throw new Error('可可分页游标没有前进');
    return { items: this._mapVideos(data.items), nextCursor: data.next || null };
  }

  _mapVideo(item) {
    const native = new URL(text(item?.url), this.config.serverUrl);
    const tab = item?.channelId == null ? null : this._client.configuration?.vodTabs?.find(tab => text(tab.channelId) === text(item.channelId));
    const channel = plain(item?.channelName || tab?.text);
    return {
      id: native.pathname === '/vod/detail' ? text(native.searchParams.get('vodId')) : item?.url ? '' : text(item?.id),
      ...(['电影', '电视剧', '剧集'].includes(channel) ? { type: channel === '电影' ? 'movie' : 'tv' } : {}),
      name: plain(item?.title), poster: this._client.image(item?.imagePath, item?.imageGroup),
      updateInfo: plain(item?.bottomLabel), year: Number.parseInt(item?.year?.name ?? item?.year, 10) || 0,
      rating: Number.parseFloat(item?.score ?? item?.topLeftLabel) || 0, tags: names(item?.labels),
      people: [...names(item?.directors).map(name => ({ name, type: PERSON.director })), ...names(item?.actors).map(name => ({ name, type: PERSON.actor }))],
    };
  }
  _mapVideos(items) {
    return requireList(items).filter(item => item && !Number(item.isAd)).map(item => this._mapVideo(item)).filter(video => video.id && video.name);
  }
  _mapEpisodes(items, siteId) {
    const headers = this._client.playbackHeaders(siteId);
    return requireList(items).filter(item => item?.id != null).map((item, index) => {
      const qualities = playbackQualities(item.playUrls ?? [], headers);
      return {
        id: text(item.id), name: plain(item.title) || `第 ${index + 1} 集`, playId: text(item.id),
        ...(qualities.length ? { qualities } : {}),
      };
    });
  }
}

const __psp_export = invocationMethods(KekeSource);

function createClient(config) {
  const entry = new URL(config.serverUrl).origin;
  if (!isHttpUrl(entry)) throw new Error('serverUrl 必须是 HTTP(S) 站点地址');
  const options = config.options ?? {};
  const storage = path.join(options.storageRoot ?? path.join(os.tmpdir(), 'panplayer-keke', hash(entry)), 'auth.json');
  let auth;
  try { auth = parseJson(fs.readFileSync(storage, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  if (!auth || !['deviceId', 'deviceCreatedAt', 'userId', 'xToken'].every(key => typeof auth[key] === 'string' && auth[key])) {
    auth = { deviceId: randomBytes(16).toString('hex').slice(0, 21), deviceCreatedAt: String(Date.now()), userId: '', xToken: '', level: '0' };
  }
  let configuration, pendingLogin, cache, logic;
  const origins = new Set([entry]);
  return {
    initialize, request, origins,
    get configuration() { return requireObject(configuration); },
    image(value, group = 'vod1') {
      if (!value) return '';
      if (isHttpUrl(value)) return value;
      const domain = options.imagePath ?? configuration?.groups?.find(item => item.id === group)?.url?.[0]?.domain;
      return domain ? domain.replace(/\/$/, '') + '/' + text(value).replace(/^\//, '') : '';
    },
    playbackHeaders(siteId) {
      const headers = configuration?.sourceHeader?.find(item => item.siteId === siteId)?.header ?? {};
      return Object.fromEntries(Object.entries(headers).flatMap(([key, value]) => value === 'Local'
        ? key.toLowerCase() === 'user-agent' ? [[key, config.headers?.['User-Agent'] ?? HEADERS['User-Agent']]] : [] : [[key, text(value)]]));
    },
  };

  async function initialize() {
    const data = requireObject(await raw(new URL('/config/prod/appInit.html', entry), {}, 'GET'));
    cache = new URL(options.cacheUrl ?? requireList(data.urls?.cache)[0]).origin;
    logic = new URL(options.logicUrl ?? requireList(data.urls?.logic)[0]).origin;
    if (!isHttpUrl(cache) || !isHttpUrl(logic)) throw new Error('可可配置缺少有效的接口地址');
    origins.add(cache); origins.add(logic);
    configuration = data;
  }
  async function ensureAuth() {
    if (auth.userId && auth.xToken) return;
    if (!pendingLogin) pendingLogin = sourceRequests.run(undefined, async () => {
      const data = await raw(new URL('/user/anonymous', logic), {}, 'POST');
      if (!data.id || !data.token) throw new Error('可可匿名登录未返回有效凭据');
      auth = { ...auth, userId: text(data.id), xToken: text(data.token), level: text(data.level ?? 2) };
      fs.mkdirSync(path.dirname(storage), { recursive: true });
      const temporary = `${storage}.tmp-${randomUUID()}`;
      try { fs.writeFileSync(temporary, JSON.stringify(auth), { mode: 0o600 }); fs.renameSync(temporary, storage); }
      finally { try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    }).finally(() => { pendingLogin = undefined; });
    return waitForRequest(pendingLogin);
  }
  async function request(target, args = {}, service = 'cache') {
    if (!configuration) throw new Error('请先初始化可可源');
    await ensureAuth();
    const address = new URL(target, service === 'logic' ? logic : cache);
    const current = auth;
    try { return await raw(address, args, 'GET'); }
    catch (error) {
      if (error.code !== 40401) throw error;
      if (auth === current) auth = { ...auth, userId: '', xToken: '', level: '0' };
      await ensureAuth();
      return raw(address, args, 'GET');
    }
  }
  async function raw(url, args, method) {
    const current = auth;
    if (method === 'GET') for (const [key, value] of Object.entries({ appId: 'kkdy', os: 'webapp', userLevel: current.level ?? '2', ...args })) {
      if (value != null) url.searchParams.set(key, text(value));
    }
    const headers = {
      ...HEADERS, Origin: entry, ...config.headers, deviceId: current.deviceId, deviceCreatedAt: current.deviceCreatedAt,
      ...(current.userId ? { userId: current.userId, 'x-token': current.xToken } : {})
    };
    const { body, encrypted } = await requestBytes(url, method, destination => {
      const ts = String(Date.now());
      const params = [...destination.searchParams].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${key}=${value}`).join('&');
      const input = `${method.toLowerCase()}|${destination.pathname}|${params}|${ts}|appId=kkdy&deviceCreatedAt=${current.deviceCreatedAt}&deviceId=${current.deviceId}&st=${headers.st}${current.userId ? `&userId=${current.userId}` : ''}|`;
      return { ...headers, ts, sign: createHmac('sha1', 'a1id2db7ced05pwnc323gezxyb').update(input).digest('hex') };
    });
    let bytes = body;
    if (encrypted) {
      const cipher = createDecipheriv('aes-256-cbc', Buffer.from('ayt5wy5afwmwrpb19k9s3psx3dymyd0n'), Buffer.from('b3t069ijy7pirw0j'));
      bytes = Buffer.concat([cipher.update(body), cipher.final()]);
    }
    const response = requireObject(parseJson(bytes.toString('utf8')));
    if (response.code != null && Number(response.code) !== 200) throw Object.assign(new Error(text(response.message) || `可可接口错误 ${response.code}`), { code: Number(response.code) });
    return response.data ?? response;
  }
}

function categoryFilters(config, categoryId) {
  const groups = requireList(config.channelListQuery ?? []).find(item => text(item.channelId) === categoryId)?.items ?? [];
  return requireList(groups).map(group => ({
    id: text(group.query), defaultValue: text(group.selected),
    filters: requireList(group.data).map(item => ({ id: text(item.id), name: text(item.name) })),
  }));
}
function listRoute(value, base, origins) {
  if (origins && !origins.has(new URL(value, base).origin)) throw new Error('无效的可可列表站点');
  if (typeof value !== 'string' || !value) return null;
  const parsed = new URL(value, 'https://keke.invalid/');
  const route = LIST_ROUTES[parsed.pathname] ?? Object.values(LIST_ROUTES).find(([target]) => target === parsed.pathname);
  if (!route) return null;
  const args = Object.fromEntries([...parsed.searchParams].filter(([key]) => !['title', 'page', 'next', 'appId', 'os', 'userLevel'].includes(key)));
  return { target: route[0], service: route[1], args, url: parsed.pathname + parsed.search };
}
function playbackQualities(items, headers) {
  return requireList(items).flatMap((play, index) => isHttpUrl(play?.url) ? [{
    id: text(play.id ?? play.resolution ?? index), name: plain(play.name) || `版本 ${index + 1}`,
    url: text(play.url), ...(Object.keys(headers).length ? { headers } : {}),
  }] : []);
}
function playbackGroup(value) {
  let group;
  try { group = JSON.parse(requireId(value, 'groupId')); } catch { throw new Error('无效的可可播放分组'); }
  if (!Array.isArray(group) || group.length !== 2 || group.some(item => typeof item !== 'string' || !item)) throw new Error('无效的可可播放分组');
  return group;
}
function names(items) { return requireList(items ?? []).flatMap(item => plain(item?.name).split(/\s*\/\s*/)).map(name => name.trim()).filter(Boolean); }
function plain(value) { return text(value).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim(); }
function text(value) { return value == null ? '' : String(value); }
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function isHttpUrl(value) { try { return typeof value === 'string' && ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }
function requireList(value) { if (!Array.isArray(value)) throw new Error('可可响应缺少数组'); return value; }
function requireObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('可可响应缺少对象'); return value; }
function requireId(value, name) { if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} 必须是非空字符串`); return value; }
function optionalText(value, name) {
  if (value == null || typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} 必须是字符串`);
  return value;
}
function positiveInteger(value, name) { if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} 必须是正整数`); return value; }
function parseJson(value) { return JSON.parse(value.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token => /^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token)) ? JSON.stringify(token) : token)); }

async function requestBytes(address, method, headers) {
  let url = address;
  const controller = new AbortController();
  const unlink = requestSignal(controller);
  const timer = setTimeout(() => controller.abort(), 25_000);
  const maxBytes = 16 * 1024 * 1024;
  try {
    for (let redirects = 3; ; redirects--) {
      const client = url.protocol === 'https:' ? https : http;
      const send = () => new Promise((resolve, reject) => {
        const request = client.request(url, { method, agent: false, signal: controller.signal, headers: { 'accept-encoding': 'gzip, deflate, br', ...headers(url) } }, resolve);
        request.on('error', reject);
        request.end();
      });
      // Retry only the read-only bootstrap before any response body is consumed.
      // Keep the same cancellation signal and overall deadline for both sends.
      const configRead = method === 'GET' && redirects === 3 && url.pathname === '/config/prod/appInit.html';
      let response;
      try {
        response = await send();
      } catch (error) {
        if (!configRead || !['ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(error.code)) throw error;
      }
      if (!response || (configRead && [502, 503, 504].includes(response.statusCode))) {
        response?.destroy();
        controller.signal.throwIfAborted();
        await new Promise(resolve => setTimeout(resolve, 250));
        controller.signal.throwIfAborted();
        response = await send();
      }
      try {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          const next = new URL(response.headers.location, url);
          if (!redirects || next.origin !== url.origin || (status === 303 && method !== 'GET')) throw new Error('可可不支持此重定向');
          url = next;
          continue;
        }
        if (status < 200 || status >= 300) throw new Error(`可可请求失败 HTTP ${status}`);
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > maxBytes) throw new Error('可可响应超过 16 MB');
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const decompress = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[text(response.headers['content-encoding'])];
        return { body: decompress ? decompress(body, { maxOutputLength: maxBytes }) : body, encrypted: response.headers.encrypted !== '0' };
      } finally { response.destroy(); }
    }
  } catch (error) {
    sourceRequests.getStore()?.throwIfAborted();
    throw error;
  } finally { clearTimeout(timer); unlink(); }
}


function waitForRequest(promise) {
  const signal = sourceRequests.getStore();
  if (!signal) return promise;
  signal.throwIfAborted();
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}

function cursorPage(cursor) {
  if (cursor == null) return 1;
  if (typeof cursor !== 'string' || !/^p:[1-9]\d*$/.test(cursor)) throw new TypeError('Invalid numbered cursor');
  const page = Number(cursor.slice(2));
  if (!Number.isSafeInteger(page)) throw new TypeError('Invalid numbered cursor');
  return page;
}

;return __psp_export;
})();
'use strict';

module.exports = {
  sites: [
    __psp_module0,
    __psp_module1,
    __psp_module2,
    __psp_module3,
    __psp_module4,
    __psp_module5,
  ],
};
