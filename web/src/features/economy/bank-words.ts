/**
 * What central banks ask to be said beside their figures, in their own words or
 * the form they give (docs/DATA-SOURCES.md has where each says so). It stays in
 * English in every language. By the area whose rate it is about; `bank` is the
 * name the server gives the source of the figure (banks.go, TestBanksHaveTheirWords).
 */
export const WORDS: Record<string, { bank: string; text: string; link?: [name: string, url: string] }> = {
  US: {
    bank: 'Federal Reserve Bank of New York',
    text: 'The Federal Funds Target Range data is subject to the Terms of Use posted at newyorkfed.org. The New York Fed is not responsible for publication of the Federal Funds Target Range data by Chartwick, does not sanction or endorse any particular republication, and has no liability for your use.',
    link: ['Terms of Use', 'https://www.newyorkfed.org/privacy/termsofuse'],
  },
  JP: { bank: 'Bank of Japan', text: 'This service uses the API provided by the "Bank of Japan Time-Series Data Search." The Bank of Japan does not guarantee the content of the service.' },
  HK: {
    bank: 'Hong Kong Monetary Authority',
    text: 'Source of the base rate: Hong Kong Monetary Authority, www.hkma.gov.hk, which owns the intellectual property rights in it. Its terms hold for whoever uses it here.',
    link: ['Terms and Conditions of Use', 'https://www.hkma.gov.hk/eng/other-information/terms-and-conditions-of-use/'],
  },
  BR: {
    bank: 'Banco Central do Brasil',
    text: 'Contains information from "Taxa de juros - Meta Selic definida pelo Copom" of the Banco Central do Brasil, which is made available under the Open Database License (ODbL).',
    link: ['ODbL', 'https://opendatacommons.org/licenses/odbl/1-0/'],
  },
  EA: { bank: 'European Central Bank', text: 'Source: European Central Bank.' },
  GB: { bank: 'Bank of England', text: 'Source: Bank of England.' },
  CH: { bank: 'Swiss National Bank', text: 'Source: Swiss National Bank.' },
  CA: { bank: 'Bank of Canada', text: 'Source: Bank of Canada.' },
  SE: { bank: 'Sveriges Riksbank', text: 'Source: Sveriges Riksbank.' },
  NO: { bank: 'Norges Bank', text: 'Source: Norges Bank.' },
  CZ: { bank: 'Czech National Bank', text: 'Source: the CNB.' },
  PL: { bank: 'Narodowy Bank Polski', text: 'Source: Narodowy Bank Polski.' },
};

/** Of these banks, by their areas or their names, each once, those with most to say first */
export const areasOf = (which: Iterable<string>): string[] => {
  const asked = new Set(which);
  return Object.keys(WORDS).filter((area) => asked.has(area) || asked.has(WORDS[area].bank));
};

export const wordsText = (which: Iterable<string>): string => areasOf(which).map((area) => WORDS[area].text).join(' ');
