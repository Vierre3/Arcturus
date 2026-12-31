import { UrlbarProvider } from "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs";
import { ProvidersManager } from "moz-src:///browser/components/urlbar/UrlbarProvidersManager.sys.mjs";
import { UrlbarResult } from "chrome://browser/content/urlbar/UrlbarResult.mjs";
import { UrlbarShared } from "chrome://browser/content/urlbar/UrlbarShared.mjs";
import { ZenSiteSearch } from "resource:///modules/ZenSiteSearch.sys.mjs";
import { PlacesUtils } from "resource://gre/modules/PlacesUtils.sys.mjs";

export { ZenSiteSearch };

export const SITE_SEARCH = UrlbarShared.RESULT_SOURCE.ZEN_SITE_SEARCH;

/** Every page you visited on a site is between these two in the history. */
export const ON_SITE = `rev_host BETWEEN get_unreversed_host(:site || '.') || '.'
                                     AND get_unreversed_host(:site || '.') || '/'`;

export const domainOf = (site) =>
  Services.eTLD.getSchemelessSite(Services.io.newURI(site.searchUrl));

/** Zen's site search only offers the search itself. This adds the pages you
 * visited there with a word starting with each one typed. */
class SitePages extends UrlbarProvider {
  get type() {
    return UrlbarShared.PROVIDER_TYPE.PROFILE;
  }

  async isActive({ searchMode, trimmedSearchString }) {
    return !!(
      searchMode?.zenSiteSearch &&
      trimmedSearchString &&
      Services.prefs.getBoolPref("browser.urlbar.suggest.history") &&
      // Off with the mod.
      Services.wm.getMostRecentWindow("navigator:browser")?.Arcturus
    );
  }

  async startQuery(context, add) {
    const instance = this.queryInstance;
    const params = {
      site: domainOf(ZenSiteSearch.getById(context.searchMode.zenSiteSearch)),
      limit: context.maxResults - 1,
    };
    const words = context.trimmedSearchString.split(/\s+/).map((word, i) => {
      const start = word.replace(/[%_\\]/g, "\\$&");
      params[`title${i}`] = `% ${start}%`;
      params[`url${i}`] = `%.%/${start}%`;
      return `(' ' || title LIKE :title${i} ESCAPE '\\'
               OR url LIKE :url${i} ESCAPE '\\')`;
    });
    const db = await PlacesUtils.promiseLargeCacheDBConnection();
    const rows = await db.execute(
      `SELECT url, title FROM moz_places
       WHERE ${ON_SITE} AND NOT hidden AND title NOTNULL
         AND ${words.join(" AND ")}
       GROUP BY title
       ORDER BY frecency DESC LIMIT :limit`,
      params,
    );
    if (instance !== this.queryInstance) return;
    for (const row of rows) {
      const url = row.getResultByName("url");
      add(
        this,
        new UrlbarResult({
          type: UrlbarShared.RESULT_TYPE.URL,
          source: SITE_SEARCH,
          payload: {
            url,
            title: row.getResultByName("title"),
            icon: UrlbarShared.getIconForUrl(url),
          },
          highlights: {
            url: UrlbarShared.HIGHLIGHT.TYPED,
            title: UrlbarShared.HIGHLIGHT.TYPED,
          },
        }),
      );
    }
  }
}

ProvidersManager.getInstanceForSap("urlbar").registerProvider(new SitePages());
