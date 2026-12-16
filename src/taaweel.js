export const isTaaweel = url => URL.parse(url)?.hostname === 'taaweel.snapkodex.com';

export function taaweelBulkPage(url) {
  const { pathname, search } = new URL(url);
  return (/^\/(?:ur\/)?quran\//.test(pathname) && (Boolean(search) || /^\/(?:ur\/)?quran\/[^/]+\/\d+\/?$/.test(pathname))) ||
    /^\/numerical_analysis\/wordcounts\/(?:root|lemma)\//.test(pathname);
}

export function taaweelEditorialPage(url) {
  const { pathname } = new URL(url);
  return /^\/(?:docs|concepts|research|insights|blog|papers|search|mizan|numerical_analysis|quran|features|disclaimer)(?:\/|$)/.test(pathname) && !taaweelBulkPage(url);
}
