import type { Block } from './block';
import { chainBlock } from './chain';
import { coinBlock } from './coin';
import { dividendsBlock, earningsBlock } from './dates';
import { factsBlock, performanceBlock, riskBlock } from './figures';
import { newsBlock } from './news';
import { optionsBlock } from './options';
import { priceBlock, rangesBlock } from './price';
import { profileBlock } from './profile';
import { ratingBlock } from './rating';
import { financialsBlock } from './reports';
import { seasonsBlock } from './seasons';
import { segmentsBlock } from './segments';

/** All blocks in the order they are shown; `again` gives what draws one anew. */
export const makeBlocks = (again: (id: Block['id']) => () => void): Block[] => [
  priceBlock,
  rangesBlock,
  factsBlock,
  coinBlock,
  chainBlock(again('chain')),
  optionsBlock,
  newsBlock(again('news')),
  performanceBlock,
  ratingBlock,
  earningsBlock,
  financialsBlock(again('financials')),
  segmentsBlock(again('segments')),
  dividendsBlock,
  seasonsBlock(again('seasons')),
  riskBlock,
  profileBlock(again('profile')),
];
