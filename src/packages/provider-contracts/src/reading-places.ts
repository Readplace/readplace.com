import type { ReadingPlace } from "@packages/domain/article";
import type { UserId } from "@packages/domain/user";

export type SaveReadingPlace = (params: { userId: UserId; url: string; place: ReadingPlace }) => Promise<void>;

export type FindReadingPlace = (params: { userId: UserId; url: string }) => Promise<ReadingPlace | undefined>;

export type DeleteReadingPlace = (params: { userId: UserId; url: string }) => Promise<void>;

export type DeleteAllReadingPlaces = (userId: UserId) => Promise<void>;

export type LoadReadingPlaces = (userId: UserId) => Promise<(url: string) => ReadingPlace | undefined>;
