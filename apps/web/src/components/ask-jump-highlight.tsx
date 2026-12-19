"use client";

import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import { consumeAskJumpTarget } from "./ask-bridge";
import "./ask-jump-highlight.module.css";

const HIGHLIGHT_CANDIDATE_SELECTOR = "p, li, blockquote, pre, h2, h3";
const HIGHLIGHT_DURATION_MS = 3_200;
const MAX_CANDIDATE_LENGTH = 2_400;

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, " ").trim();
}

function splitTokens(value: string): string[] {
  return value
    .split(/[\s，。！？、；：,.!?;:()（）「」『』"'`—-]+/u)
    .filter((token) => token.length >= 2);
}

function scoreCandidate(text: string, query: string, tokens: string[]): number {
  if (text.includes(query)) {
    return 1_000 + Math.min(query.length, 200) - text.length * 0.05;
  }
  if (text.length >= 8 && query.includes(text)) {
    return 800 + Math.min(text.length, 400);
  }
  if (query.length > 24 && text.includes(query.slice(0, 24))) {
    return 700 - text.length * 0.04;
  }
  if (tokens.length === 0) return 0;
  let hits = 0;
  for (const token of tokens) {
    if (text.includes(token)) hits += 1;
  }
  const minHits = tokens.length >= 3 ? 2 : 1;
  if (hits < minHits) return 0;
  return (hits / tokens.length) * 500 - text.length * 0.02;
}

function findBestMatch(container: Element, query: string): HTMLElement | null {
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery) return null;

  const tokens = splitTokens(normalizedQuery);
  const candidates = container.querySelectorAll<HTMLElement>(HIGHLIGHT_CANDIDATE_SELECTOR);
  let bestElement: HTMLElement | null = null;
  let bestScore = 0;

  for (const candidate of candidates) {
    const text = normalizeText(candidate.textContent ?? "");
    if (text.length === 0 || text.length > MAX_CANDIDATE_LENGTH) continue;
    const score = scoreCandidate(text, normalizedQuery, tokens);
    if (score > bestScore) {
      bestScore = score;
      bestElement = candidate;
    }
  }

  return bestElement;
}

export function AskJumpHighlight({
  containerSelector = ".curation-detail__article",
}: {
  containerSelector?: string;
}) {
  const { pathname } = useLocation();

  useEffect(() => {
    const target = consumeAskJumpTarget(pathname);
    if (!target) return;

    const container = document.querySelector(containerSelector);
    if (!container) return;

    const matched = (target.snippet ? findBestMatch(container, target.snippet) : null)
      ?? findBestMatch(container, target.title);
    if (!matched) return;

    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    matched.scrollIntoView({
      behavior: reduced ? "instant" : "smooth",
      block: "center",
    });
    matched.setAttribute("data-ask-highlight", "true");

    const timer = window.setTimeout(() => {
      matched.removeAttribute("data-ask-highlight");
    }, HIGHLIGHT_DURATION_MS);

    return () => {
      window.clearTimeout(timer);
      matched.removeAttribute("data-ask-highlight");
    };
  }, [containerSelector, pathname]);

  return null;
}
