import type { curationItemSchema, curationListItemSchema } from "@/lib/curation-schema";

export const CURATION_PAGE_SIZE = 20;

export type CurationItem = typeof curationItemSchema.Type;
export type CurationListItem = typeof curationListItemSchema.Type;
