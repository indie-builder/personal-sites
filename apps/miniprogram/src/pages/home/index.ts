import {
  createFeed,
  dateLabel,
  profile,
  run,
  SEARCH_SCOPES,
  searchSite,
  sections,
  SITE_ORIGIN,
  stashRow,
  type FeedState,
  type SearchResultScope,
  type SearchScope,
  type Section,
} from "../../lib/runtime";

type FeedView = Omit<FeedState, "items"> & { items: Omit<FeedState["items"][number], "raw">[] };
type SearchHitView = {
  id: string;
  scope: SearchResultScope;
  section: Section;
  scopeLabel: string;
  title: string;
  snippet: string;
  meta: string;
  href: string;
  publishedAt: string | null;
};
type FeedController = ReturnType<typeof createFeed>;
type LoadMode = "initial" | "more" | "refresh";
type HomeData = {
  sections: typeof sections;
  sectionLabels: string[];
  section: Section;
  sectionIndex: number;
  sectionLabel: string;
  feeds: Record<Section, FeedView>;
  searchOpen: boolean;
  searchQuery: string;
  searchScope: SearchScope;
  searchScopeIndex: number;
  searchScopeLabel: string;
  searchScopeLabels: string[];
  searchLoading: boolean;
  searchLoaded: boolean;
  searchError: string;
  searchTotal: number;
  searchResults: SearchHitView[];
};
type HomeMethods = {
  _active: boolean;
  _controllers: Partial<Record<Section, FeedController>>;
  _cancels: Partial<Record<Section, () => void>>;
  _loadModes: Partial<Record<Section, LoadMode>>;
  _positions: Partial<Record<Section, number>>;
  _scrollTop: number;
  _scrollToken: number;
  _switching: boolean;
  _searchCancel: (() => void) | undefined;
  _searchToken: number;
  loadFeed(mode?: LoadMode): void;
  selectSection(event: WechatMiniprogram.TouchEvent): void;
  selectSectionIndex(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  activate(id: string | undefined): void;
  toggleSearch(): void;
  onSearchInput(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  selectSearchScopeIndex(event: WechatMiniprogram.CustomEvent<{ value: string }>): void;
  clearSearch(): void;
  submitSearch(): void;
  openSearchHit(event: WechatMiniprogram.TouchEvent): void;
  onPageScroll(options: WechatMiniprogram.Page.IPageScrollOption): void;
  openDetail(event: WechatMiniprogram.TouchEvent): void;
  openAbout(): void;
  retry(): void;
};

function emptyFeed(): FeedView {
  return { items: [], loading: false, refreshing: false, hasMore: true, error: "", loaded: false };
}

function searchSection(scope: SearchResultScope): Section {
  switch (scope) {
    case "daily": return "curation";
    case "ai-news":
    case "prompts":
    case "design":
    case "douyin":
    case "open-source": return scope;
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

function searchScopeLabel(scope: SearchScope): string {
  return SEARCH_SCOPES.find((item) => item.id === scope)?.label ?? "全部";
}

const homePage: WechatMiniprogram.Page.Options<HomeData, HomeMethods> = {
  data: {
    sections,
    sectionLabels: sections.map((section) => section.label),
    section: "ai-news",
    sectionIndex: 0,
    sectionLabel: sections[0]?.label ?? "每日动态",
    feeds: { "ai-news": emptyFeed(), curation: emptyFeed(), prompts: emptyFeed(), design: emptyFeed(), douyin: emptyFeed(), "open-source": emptyFeed() },
    searchOpen: false,
    searchQuery: "",
    searchScope: "all",
    searchScopeIndex: 0,
    searchScopeLabel: SEARCH_SCOPES[0].label,
    searchScopeLabels: SEARCH_SCOPES.map((item) => item.label),
    searchLoading: false,
    searchLoaded: false,
    searchError: "",
    searchTotal: 0,
    searchResults: [],
  },
  _active: false,
  _controllers: {},
  _cancels: {},
  _loadModes: {},
  _positions: {},
  _scrollTop: 0,
  _scrollToken: 0,
  _switching: false,
  _searchCancel: undefined,
  _searchToken: 0,

  onLoad(query) {
    this._active = true;
    this._controllers = {};
    this._cancels = {};
    this._loadModes = {};
    this._positions = {};
    this._scrollTop = 0;
    this._scrollToken = 0;
    this._switching = false;
    this._searchCancel = undefined;
    this._searchToken = 0;
    const selected = sections.find((section) => section.id === query.section) ?? sections[0];
    if (selected) this.setData({ section: selected.id, sectionIndex: sections.indexOf(selected), sectionLabel: selected.label });
    this.loadFeed();
  },

  loadFeed(mode = "initial") {
    if (!this._active) return;
    const section = this.data.section;
    const feed = this._controllers[section] ?? createFeed(section, (state) => {
      if (!this._active) return;
      const view: FeedView = {
        ...state,
        items: state.items.map(({ id, title, summary, meta, date, thumbnail }) => ({ id, title, summary, meta, date, thumbnail })),
      };
      this.setData({ [`feeds.${section}`]: view });
    });
    this._controllers[section] = feed;
    if (feed.state.loading || feed.state.refreshing || (mode === "initial" && feed.state.loaded) || (mode === "more" && !feed.state.hasMore && !feed.state.error)) {
      if (mode === "refresh") wx.stopPullDownRefresh();
      return;
    }
    this._loadModes[section] = mode;
    this._cancels[section] = run(feed.load(mode), () => {
      delete this._cancels[section];
      if (mode === "refresh") wx.stopPullDownRefresh();
    });
  },

  selectSection(event) {
    this.activate(event.currentTarget.dataset.section);
  },

  selectSectionIndex(event) {
    this.activate(sections[Number(event.detail.value)]?.id);
  },

  activate(id) {
    const selected = sections.find((section) => section.id === id);
    if (!selected) return;
    if (selected.id === this.data.section && !this.data.searchOpen) return;
    if (this.data.searchOpen) {
      this._searchCancel?.();
      this._searchCancel = undefined;
      this._searchToken++;
    }
    if (selected.id === this.data.section) {
      this.setData({ searchOpen: false, searchLoading: false });
      return;
    }
    if (!this._switching) this._positions[this.data.section] = this._scrollTop;
    const position = this._positions[selected.id] ?? 0;
    // 切换期间的滚动事件来自旧栏目或本次恢复，写入会污染目标栏目的阅读位置。
    const token = ++this._scrollToken;
    this._scrollTop = position;
    this._switching = true;
    const settle = () => {
      if (token !== this._scrollToken) return;
      this._scrollTop = position;
      this._switching = false;
    };
    this.setData({ section: selected.id, sectionIndex: sections.indexOf(selected), sectionLabel: selected.label, searchOpen: false, searchLoading: false }, () => {
      if (!this._active || token !== this._scrollToken) return;
      wx.pageScrollTo({ scrollTop: position, duration: 0, complete: settle, fail: settle });
    });
    if (!this._controllers[selected.id]?.state.error) this.loadFeed();
  },

  toggleSearch() {
    if (this.data.searchOpen) {
      this._searchCancel?.();
      this._searchCancel = undefined;
      this._searchToken++;
      this.setData({ searchOpen: false, searchLoading: false });
      return;
    }
    this.setData({ searchOpen: true });
  },

  onSearchInput(event) {
    const searchQuery = event.detail.value;
    if (!searchQuery.trim()) {
      this._searchCancel?.();
      this._searchCancel = undefined;
      this._searchToken++;
      this.setData({ searchQuery, searchLoading: false, searchLoaded: false, searchError: "", searchTotal: 0, searchResults: [] });
      return;
    }
    this.setData({ searchQuery, searchError: "" });
  },

  selectSearchScopeIndex(event) {
    const index = Number(event.detail.value);
    const scope = SEARCH_SCOPES[index];
    if (!scope || scope.id === this.data.searchScope) return;
    this.setData({ searchScope: scope.id, searchScopeIndex: index, searchScopeLabel: scope.label });
    if (this.data.searchQuery.trim()) this.submitSearch();
  },

  clearSearch() {
    this._searchCancel?.();
    this._searchCancel = undefined;
    this._searchToken++;
    this.setData({ searchQuery: "", searchLoading: false, searchLoaded: false, searchError: "", searchTotal: 0, searchResults: [] });
  },

  submitSearch() {
    if (!this._active) return;
    const query = this.data.searchQuery.trim();
    this._searchCancel?.();
    this._searchCancel = undefined;
    const token = ++this._searchToken;
    if (!query) {
      this.setData({ searchLoading: false, searchLoaded: false, searchError: "", searchTotal: 0, searchResults: [] });
      return;
    }
    const scope = this.data.searchScope;
    this.setData({ searchLoading: true, searchError: "" });
    this._searchCancel = run(
      searchSite(query, scope),
      (response) => {
        if (!this._active || token !== this._searchToken) return;
        this._searchCancel = undefined;
        const searchResults: SearchHitView[] = response.items.map((item) => {
          const scopeText = searchScopeLabel(item.scope);
          const date = dateLabel(item.publishedAt);
          return {
            id: item.id,
            scope: item.scope,
            section: searchSection(item.scope),
            scopeLabel: scopeText,
            title: item.title,
            snippet: item.snippet,
            meta: [scopeText, date, item.meta].filter(Boolean).join(" · "),
            href: item.href,
            publishedAt: item.publishedAt,
          };
        });
        this.setData({ searchLoading: false, searchLoaded: true, searchError: "", searchTotal: response.total, searchResults });
      },
      (error) => {
        if (!this._active || token !== this._searchToken) return;
        this._searchCancel = undefined;
        this.setData({ searchLoading: false, searchLoaded: true, searchError: error instanceof Error ? error.message : "搜索暂时不可用，请重试。" });
      },
    );
  },

  openSearchHit(event) {
    const hit = this.data.searchResults[Number(event.currentTarget.dataset.index)];
    if (!hit) return;
    if (hit.scope === "ai-news") {
      wx.navigateTo({
        url: `/pages/detail/index?section=ai-news&id=${encodeURIComponent(hit.id)}`,
        fail: () => wx.showToast({ title: "页面未能打开，请重试", icon: "none" }),
      });
      return;
    }
    const cached = this._controllers[hit.section]?.state.items.find((item) => item.id === hit.id);
    if (cached) {
      stashRow(hit.section, cached);
      wx.navigateTo({
        url: `/pages/detail/index?section=${hit.section}&id=${encodeURIComponent(hit.id)}`,
        fail: () => wx.showToast({ title: "页面未能打开，请重试", icon: "none" }),
      });
      return;
    }
    const sourceUrl = hit.href.startsWith("/") && !hit.href.startsWith("//") ? `${SITE_ORIGIN}${hit.href}` : "";
    wx.navigateTo({
      url: "/pages/detail/index?citation=1",
      success: (result) => {
        result.eventChannel.emit("citation", {
          title: hit.title,
          content: hit.snippet || hit.meta,
          sourceUrl,
          scope: hit.scope,
          section: hit.section,
          publishedAt: hit.publishedAt ?? undefined,
        });
      },
      fail: () => wx.showToast({ title: "页面未能打开，请重试", icon: "none" }),
    });
  },

  onPageScroll(event) {
    if (this._switching || this.data.searchOpen) return;
    this._scrollTop = event.scrollTop;
    this._positions[this.data.section] = event.scrollTop;
  },

  onPullDownRefresh() {
    if (this.data.searchOpen) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadFeed("refresh");
  },

  onReachBottom() {
    if (this.data.searchOpen) return;
    const state = this._controllers[this.data.section]?.state;
    if (state?.loaded && state.hasMore && !state.loading && !state.refreshing && !state.error) this.loadFeed("more");
  },

  retry() {
    this.loadFeed(this._loadModes[this.data.section] ?? "initial");
  },

  openDetail(event) {
    const section = this.data.section;
    const row = this._controllers[section]?.state.items.find((item) => item.id === event.currentTarget.dataset.id);
    if (!row) {
      wx.showToast({ title: "内容已更新，请刷新后重试", icon: "none" });
      return;
    }
    stashRow(section, row);
    wx.navigateTo({
      url: `/pages/detail/index?section=${section}&id=${encodeURIComponent(row.id)}`,
      fail: () => wx.showToast({ title: "页面未能打开，请重试", icon: "none" }),
    });
  },

  openAbout() {
    wx.switchTab({ url: "/pages/about/index", fail: () => wx.showToast({ title: "页面未能打开，请重试", icon: "none" }) });
  },

  onUnload() {
    this._active = false;
    this._switching = false;
    this._scrollToken++;
    this._searchToken++;
    this._searchCancel?.();
    this._searchCancel = undefined;
    for (const cancel of Object.values(this._cancels)) cancel?.();
    for (const feed of Object.values(this._controllers)) feed?.dispose();
    this._cancels = {};
    this._controllers = {};
    this._loadModes = {};
    this._positions = {};
    wx.stopPullDownRefresh();
  },

  onShareAppMessage() {
    return { title: `${profile.name} · ${this.data.sectionLabel}`, path: `/pages/home/index?section=${this.data.section}` };
  },
};

Page(homePage);
