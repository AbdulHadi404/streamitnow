export class HttpError extends Error {
  constructor (status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Parse a single "bytes=" Range header.
 * Returns null when there is no (usable) range, -1 when it is unsatisfiable.
 */
export function parseRange (header, size) {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim())
  if (!m) return null
  let start
  let end
  if (m[1] === '') {
    const suffix = Number(m[2])
    if (!suffix) return -1
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start > end || start >= size) return -1
  return { start, end }
}

function waitDrainOrClose (res) {
  return new Promise(resolve => {
    const done = () => {
      res.off('drain', done)
      res.off('close', done)
      resolve()
    }
    res.on('drain', done)
    res.on('close', done)
  })
}

/**
 * Stream bytes [start, end] of a WebTorrent file to an HTTP response.
 * Pieces are prioritised as they are requested, so this is what makes
 * "play before it's downloaded" work.
 */
export async function pipeFileRange (file, res, start, end) {
  let remaining = end - start + 1
  if (remaining <= 0) return res.end()

  const it = file[Symbol.asyncIterator]({ start, end })
  let closed = false
  const onClose = () => {
    closed = true
    // Unblocks an iterator that is waiting on a piece nobody wants anymore.
    Promise.resolve(it.return?.()).catch(() => {})
  }
  res.once('close', onClose)

  try {
    for await (const chunk of it) {
      if (closed) break
      const buf = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      remaining -= buf.length
      if (!res.write(buf)) await waitDrainOrClose(res)
      if (remaining <= 0 || closed) break
    }
  } catch (err) {
    if (!closed) console.warn('[stream]', err.message)
  } finally {
    res.off('close', onClose)
    if (!res.writableEnded && !closed) res.end()
  }
}
