import type { Header } from '../view/replay'

/** Files of the game server, kept by the browser: finished matches and the one that goes on. */
const open = () => new Promise<IDBDatabase>((done, fail) => {
  const request = indexedDB.open('arena-matches', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('files')
  request.onsuccess = () => done(request.result)
  request.onerror = () => fail(request.error)
})
let base: Promise<IDBDatabase> | undefined

async function ask<T>(mode: IDBTransactionMode, f: (files: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const files = (await (base ??= open())).transaction('files', mode).objectStore('files')
  return new Promise((done, fail) => {
    const request = f(files)
    request.onsuccess = () => done(request.result)
    request.onerror = () => fail(request.error)
  })
}
export type Files = Record<string, Uint8Array>
/** If the browser keeps nothing, the game goes on, only without records. */
export async function all(): Promise<Files> {
  try {
    const [names, data] = await Promise.all([ask('readonly', (f) => f.getAllKeys()), ask('readonly', (f) => f.getAll() as IDBRequest<Uint8Array[]>)])
    return Object.fromEntries(names.flatMap((name, i) => (data[i] ? [[String(name), data[i]]] : [])))
  } catch {
    return {}
  }
}
export const save = (name: string, data: Uint8Array | null) => ask('readwrite', (f): IDBRequest => (data ? f.put(data, name) : f.delete(name))).then(() => {}, () => {})
export const read = (name: string) => ask('readonly', (f) => f.get(name) as IDBRequest<Uint8Array | undefined>).catch(() => undefined)

/** The first lines of the last matches, the newest first. */
export function headers(files: Files, count: number): Header[] {
  return Object.keys(files).filter((n) => n.endsWith('.match')).sort().reverse().slice(0, count)
    .map((n) => JSON.parse(new TextDecoder().decode(files[n]!.subarray(0, files[n]!.indexOf(10)))))
}
