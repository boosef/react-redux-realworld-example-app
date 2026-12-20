import { describe, it, expect } from 'vitest';
import articleList from './articleList';
import {
  APPLY_TAG_FILTER,
  ARTICLE_FAVORITED,
  ARTICLE_UNFAVORITED,
  CHANGE_TAB,
  HOME_PAGE_LOADED,
  HOME_PAGE_UNLOADED,
  PROFILE_FAVORITES_PAGE_LOADED,
  PROFILE_FAVORITES_PAGE_UNLOADED,
  PROFILE_PAGE_LOADED,
  PROFILE_PAGE_UNLOADED,
  SET_PAGE
} from '../constants/actionTypes';

const a = { slug: 'a', favorited: false, favoritesCount: 1 };
const b = { slug: 'b', favorited: false, favoritesCount: 0 };
const pager = () => {};

describe('articleList reducer', () => {
  it('starts empty', () => {
    expect(articleList(undefined, { type: '@@INIT' })).toEqual({});
  });

  it.each([ARTICLE_FAVORITED, ARTICLE_UNFAVORITED])('updates only the matching article on %s', type => {
    const state = articleList({ articles: [a, b] }, {
      type,
      payload: { article: { ...a, favorited: true, favoritesCount: 2, title: 'ignored' } }
    });
    expect(state.articles).toEqual([{ ...a, favorited: true, favoritesCount: 2 }, b]);
  });

  // Pre-existing finding F, same class as baseline §7 defect 6: an error
  // response has no `article`.
  it('throws when favoriting fails', () => {
    expect(() => articleList({ articles: [a] }, { type: ARTICLE_FAVORITED, error: true, payload: { errors: {} } }))
      .toThrow(TypeError);
  });

  it('replaces the page of articles on SET_PAGE', () => {
    expect(articleList({ tab: 'all' }, { type: SET_PAGE, page: 2, payload: { articles: [b], articlesCount: 21 } }))
      .toEqual({ tab: 'all', articles: [b], articlesCount: 21, currentPage: 2 });
  });

  it('switches to a tag on APPLY_TAG_FILTER', () => {
    expect(articleList({ tab: 'all', currentPage: 3 }, {
      type: APPLY_TAG_FILTER, tag: 'dragons', pager, payload: { articles: [a], articlesCount: 1 }
    })).toEqual({ pager, articles: [a], articlesCount: 1, tab: null, tag: 'dragons', currentPage: 0 });
  });

  it('loads tags and the first page of articles on HOME_PAGE_LOADED', () => {
    expect(articleList({}, {
      type: HOME_PAGE_LOADED, tab: 'feed', pager,
      payload: [{ tags: ['x'] }, { articles: [a, b], articlesCount: 2 }]
    })).toEqual({ pager, tags: ['x'], articles: [a, b], articlesCount: 2, currentPage: 0, tab: 'feed' });
  });

  it('switches tabs and clears the tag on CHANGE_TAB', () => {
    expect(articleList({ tag: 'x', currentPage: 2 }, {
      type: CHANGE_TAB, tab: 'all', pager, payload: { articles: [b], articlesCount: 1 }
    })).toEqual({ pager, articles: [b], articlesCount: 1, tab: 'all', currentPage: 0, tag: null });
  });

  it.each([PROFILE_PAGE_LOADED, PROFILE_FAVORITES_PAGE_LOADED])('loads the profile articles on %s', type => {
    expect(articleList({}, { type, pager, payload: [{ profile: {} }, { articles: [a], articlesCount: 1 }] }))
      .toEqual({ pager, articles: [a], articlesCount: 1, currentPage: 0 });
  });

  // Baseline §7 defect 6: page loads assume the payload is the array of
  // responses, but a failed load's payload is the error body.
  it.each([HOME_PAGE_LOADED, PROFILE_PAGE_LOADED])('throws when %s carries an error (baseline §7 defect 6)', type => {
    expect(() => articleList({}, { type, error: true, payload: { errors: {} } })).toThrow(TypeError);
  });

  it.each([HOME_PAGE_UNLOADED, PROFILE_PAGE_UNLOADED, PROFILE_FAVORITES_PAGE_UNLOADED])('resets on %s', type => {
    expect(articleList({ articles: [a] }, { type })).toEqual({});
  });
});
