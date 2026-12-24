import { request } from '../../net/api';
import { paramsOf, type Flow, type Market } from './flow';

/** Replies of /api/news/stories; docs/API.md, "News". Texts are from outside. */
export interface Copy {
  title: string;
  paper: string;
  url: string;
  time: number;
}

export interface Story extends Copy {
  id: string;
  kind: 'news' | 'filing';
  source: string;
  lang?: string;
  symbols?: string[];
  markets?: Market[];
  /** The same story in other papers, the first of them first */
  more?: Copy[];
  /** Of a filing: "8-K", what it tells by the numbers of the SEC, and the day it is about */
  form?: string;
  items?: string[];
  of?: string;
  dayOnly?: boolean;
}

export interface StoriesReply {
  stories: Story[];
  total: number;
  papers: Array<{ name: string; n: number }>;
  asOf: number;
  /** Questions to sources that have no answer yet */
  waiting: number;
  silent?: string[];
  /** Questions there was no room for */
  left?: number;
  symbols?: number;
  asked?: number;
}

export const getStories = (flow: Flow, limit: number, signal?: AbortSignal): Promise<StoriesReply> => request(`/api/news/stories?${paramsOf(flow, limit)}`, { signal });
