"use client";

import { useQuery } from "@tanstack/react-query";
import { photoRefusal } from "@/lib/assets/people-rules";
import type { TimeRange } from "@/lib/assets/people-ranges";

/** A person in the brand's footage, as GET /api/assets/people returns them. Not a workspace member. */
export interface BrandPerson {
  id: string;
  name: string;
  photoUrl: string | null;
  notes: string | null;
  /** Their Instagram username, no "@", or null. */
  instagramHandle?: string | null;
  assetCount: number;
}

/** A person on one asset (the asset page's chips), as lib/assets/people.ts AssetPerson sends them. */
export interface AssetPersonChip {
  id: string;
  name: string;
  photoUrl: string | null;
  /** person (by hand) or auto (the face matcher). */
  source?: "person" | "auto";
  confidence?: number | null;
  /** Videos: when they are on screen, in seconds. */
  ranges?: TimeRange[];
  secondsOnScreen?: number | null;
}

/** Who is on an asset, and the face matcher's suggestions waiting for a person. */
export interface AssetPeopleState {
  people: AssetPersonChip[];
  suggested: AssetPersonChip[];
}

export const brandPeopleKey = (brandId: string | undefined) => ["assets", "people", brandId] as const;

export function useBrandPeople(brandId: string | undefined) {
  return useQuery({
    queryKey: brandPeopleKey(brandId),
    enabled: Boolean(brandId),
    staleTime: 15_000,
    queryFn: async (): Promise<BrandPerson[]> => {
      const res = await fetch(`/api/assets/people?brandId=${brandId}`);
      if (!res.ok) throw new Error("Could not load people.");
      return ((await res.json()) as { people?: BrandPerson[] }).people ?? [];
    },
  });
}

/** The server's message for a failed call, or the fallback. */
async function failure(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { message?: string } | null;
  return new Error(body?.message ?? fallback);
}

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export async function createBrandPerson(brandId: string, name: string): Promise<BrandPerson> {
  const res = await fetch("/api/assets/people", json("POST", { brandId, name }));
  if (!res.ok) throw await failure(res, "Could not add the person.");
  return ((await res.json()) as { person: BrandPerson }).person;
}

export async function renameBrandPerson(personId: string, name: string): Promise<void> {
  const res = await fetch(`/api/assets/people/${personId}`, json("PATCH", { name }));
  if (!res.ok) throw await failure(res, "Could not rename the person.");
}

/** Sets (or clears, with "") the person's Instagram username. The server cleans and checks it again. */
export async function setPersonInstagram(personId: string, handle: string): Promise<void> {
  const res = await fetch(`/api/assets/people/${personId}`, json("PATCH", { instagramHandle: handle.trim() || null }));
  if (!res.ok) throw await failure(res, "That is not an Instagram username. Use letters, numbers, periods and underscores.");
}

export async function removeBrandPerson(personId: string): Promise<void> {
  const res = await fetch(`/api/assets/people/${personId}`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, "Could not remove the person.");
}

/** Sends a face photo: checked here first, put straight to storage, then made small and kept by the server. */
export async function uploadPersonPhoto(personId: string, file: File): Promise<void> {
  const refusal = photoRefusal({ name: file.name, type: file.type, size: file.size });
  if (refusal) throw new Error(refusal.message);
  const start = await fetch(`/api/assets/people/${personId}/photo`, json("POST", { action: "start", filename: file.name, contentType: file.type, size: file.size }));
  if (!start.ok) throw await failure(start, "Could not start the upload.");
  const { uploadId, url } = (await start.json()) as { uploadId: string; url: string };
  const put = await fetch(url, { method: "PUT", body: file, headers: file.type ? { "content-type": file.type } : undefined }).catch(() => null);
  if (!put?.ok) throw new Error("The photo didn't upload. Try again.");
  const finish = await fetch(`/api/assets/people/${personId}/photo`, json("POST", { action: "finish", uploadId, filename: file.name }));
  if (!finish.ok) throw await failure(finish, "Could not save the photo.");
}

export async function removePersonPhoto(personId: string): Promise<void> {
  const res = await fetch(`/api/assets/people/${personId}/photo`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, "Could not remove the photo.");
}

/** Tags (or untags) one person on one asset; also confirms a suggestion (on) or answers "Not them" (off). */
export async function setAssetPerson(assetId: string, personId: string, on: boolean): Promise<AssetPeopleState> {
  const res = on
    ? await fetch(`/api/assets/${assetId}/people`, json("POST", { personId }))
    : await fetch(`/api/assets/${assetId}/people?personId=${encodeURIComponent(personId)}`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, on ? "Could not tag the person." : "Could not remove the tag.");
  const body = (await res.json()) as Partial<AssetPeopleState>;
  return { people: body.people ?? [], suggested: body.suggested ?? [] };
}

/** The most assets the server takes in one bulk call (lib/assets/people.ts BULK_TAG_MAX). */
export const BULK_TAG_CHUNK = 500;

/** Tags (or untags) one person on many assets, in chunks the server accepts. Answers how many were done. */
export async function tagPersonOnAssets(brandId: string, personId: string, assetIds: string[], action: "add" | "remove"): Promise<number> {
  let done = 0;
  for (let i = 0; i < assetIds.length; i += BULK_TAG_CHUNK) {
    const res = await fetch("/api/assets/people/tag", json("POST", { brandId, personId, assetIds: assetIds.slice(i, i + BULK_TAG_CHUNK), action }));
    if (!res.ok) throw await failure(res, "Could not tag the assets.");
    done += ((await res.json()) as { done: number }).done;
  }
  return done;
}

/** One of a person's extra reference photos (GET /api/assets/people/[id]/photos). The main photo is the person's `photoUrl`. */
export interface ExtraPhoto {
  id: string;
  photoUrl: string | null;
}

/** The most photos one person may have, the main one included (lib/assets/people-photos.ts MAX_PERSON_PHOTOS). */
export const MAX_PERSON_PHOTOS = 8;

export const extraPhotosKey = (personId: string) => ["assets", "people", "photos", personId] as const;

export function useExtraPhotos(personId: string | undefined) {
  return useQuery({
    queryKey: extraPhotosKey(personId ?? ""),
    enabled: Boolean(personId),
    queryFn: async (): Promise<ExtraPhoto[]> => {
      const res = await fetch(`/api/assets/people/${personId}/photos`);
      if (!res.ok) throw new Error("Could not load the photos.");
      return ((await res.json()) as { photos?: ExtraPhoto[] }).photos ?? [];
    },
  });
}

/** Adds one more reference photo: checked here first, put straight to storage, then made small and kept by the server. */
export async function addExtraPersonPhoto(personId: string, file: File): Promise<void> {
  const refusal = photoRefusal({ name: file.name, type: file.type, size: file.size });
  if (refusal) throw new Error(refusal.message);
  const url = `/api/assets/people/${personId}/photos`;
  const start = await fetch(url, json("POST", { action: "start", filename: file.name, contentType: file.type, size: file.size }));
  if (!start.ok) throw await failure(start, "Could not start the upload.");
  const { uploadId, url: putUrl } = (await start.json()) as { uploadId: string; url: string };
  const put = await fetch(putUrl, { method: "PUT", body: file, headers: file.type ? { "content-type": file.type } : undefined }).catch(() => null);
  if (!put?.ok) throw new Error("The photo didn't upload. Try again.");
  const finish = await fetch(url, json("POST", { action: "finish", uploadId, filename: file.name }));
  if (!finish.ok) throw await failure(finish, "Could not save the photo.");
}

export async function removeExtraPersonPhoto(personId: string, photoId: string): Promise<void> {
  const res = await fetch(`/api/assets/people/${personId}/photos?photoId=${encodeURIComponent(photoId)}`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, "Could not remove the photo.");
}
