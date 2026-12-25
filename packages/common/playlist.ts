export type PlaylistItem = {
  id: string;
  md5: string;
  flags?: number;
  start?: number;
  duration?: number;
  // rank: number;
};

// export type CreatePlaylistItem = Omit<PlaylistItem, 'rank'>;

type ISODate = string;

export type Playlist = {
  id: number;
  name: string;
  flags: number;
  /** Opaque snapshot token. Only echo it when returned by the host. */
  revision?: string;
  creationTime?: ISODate;
  lastUsed?: ISODate;
  items: PlaylistItem[];
};

export const getNextPlaylistItemId = (
  items: readonly PlaylistItem[],
  current?: string,
): string | undefined => {
  if (!items.length) return undefined;
  const index = items.findIndex(item => item.id === current);
  return items[(index + 1) % items.length]?.id;
};

export type CreatePlaylist = Pick<Playlist, 'name' | 'flags'> & {
  items?: Omit<PlaylistItem, 'id'>[];
};
// & {
//   items?: PlaylistItem[];
// };

/*
type UpdateProps<T> = {
  [P in keyof T]?: T[P] | null;
};
*/

// export type PlaylistChanges = Omit<Playlist, 'id'>;

// export type UpdatePlaylist = {
//   id: number;
//   changes: PlaylistChanges;
// };

export type InsertMedia = {
  id: number;
  insert: string[];
};

export type RemoveMedia = {
  id: number;
  itemId: string;
};

// const playlistChangeProps: (keyof PlaylistChanges)[] = [
//   'name',
//   'flags',
//   'creationTime',
//   'lastUsed',
// ];
//
// export const shouldPlaylistUpdate = (changes: PlaylistChanges): boolean =>
//   Object.keys(changes).some(key => playlistChangeProps.includes(key as keyof PlaylistChanges));
