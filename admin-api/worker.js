const JSON_PATH = 'public/data/challenges.json'
const IMAGE_PREFIX = 'public/images/'
const PAGES_JSON_PATH = 'data/challenges.json'
const PAGES_IMAGE_PREFIX = 'images/'
const MAX_IMAGE_BYTES = 6 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024
const MAX_UPLOADS = 12
const MAX_CHALLENGES = 500
const KV_CHALLENGES_KEY = 'challenges'
const KV_IMAGE_PREFIX = 'image:'
const KV_LEADERBOARD_VERSION_KEY = 'leaderboard-version'
const KV_EDITIONS_KEY = 'editions'
const KV_EDITION_PREFIX = 'edition:'
const KV_LEADERBOARD_PREFIX = 'leaderboard:'
const TOKEN_LIFETIME_SECONDS = 60 * 60 * 4

function response(body, status, origin, env, extraHeaders = {}) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  })
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)
  if (origin && allowedOrigins.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Vary', 'Origin')
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    headers.set('Access-Control-Max-Age', '600')
  }
  return new Response(JSON.stringify(body), { status, headers })
}

function base64UrlEncode(bytes) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function base64UrlDecode(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)))
}

async function constantTimeEqual(left, right) {
  const encoder = new TextEncoder()
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ])
  const a = new Uint8Array(leftHash)
  const b = new Uint8Array(rightHash)
  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index]
  return difference === 0
}

async function createToken(username, role, secret) {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ sub: username, role, exp: Math.floor(Date.now() / 1000) + TOKEN_LIFETIME_SECONDS })))
  return `${payload}.${base64UrlEncode(await hmac(payload, secret))}`
}

async function verifyAccount(token, env) {
  if (!token || !env.ADMIN_SESSION_SECRET) return null
  const [payload, signature, extra] = token.split('.')
  if (!payload || !signature || extra) return null
  try {
    if (!await constantTimeEqual(base64UrlEncode(await hmac(payload, env.ADMIN_SESSION_SECRET)), signature)) return null
    const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)))
    const validAdmin = claims.role === 'admin' && claims.sub === env.ADMIN_USERNAME
    const validSelector = claims.role === 'selector' && Boolean(env.SELECTOR_PASSWORD && env.SELECTOR_PASSWORD.length >= 16) && claims.sub === (env.SELECTOR_USERNAME || 'Selector')
    if (!(validAdmin || validSelector) || !Number.isInteger(claims.exp) || claims.exp <= Math.floor(Date.now() / 1000)) return null
    return { username: claims.sub, role: claims.role }
  } catch {
    return null
  }
}

async function verifyToken(token, env) {
  return Boolean(await verifyAccount(token, env))
}

async function authenticateAccount(username, password, env) {
  const validAdminUsername = await constantTimeEqual(username, env.ADMIN_USERNAME)
  const validAdminPassword = await constantTimeEqual(password, env.ADMIN_PASSWORD)
  const selectorUsername = env.SELECTOR_USERNAME || 'Selector'
  const selectorPassword = env.SELECTOR_PASSWORD || ''
  const validSelectorUsername = await constantTimeEqual(username, selectorUsername)
  const validSelectorPassword = selectorPassword.length >= 16 && await constantTimeEqual(password, selectorPassword)
  if (validAdminUsername && validAdminPassword) return { username: env.ADMIN_USERNAME, role: 'admin' }
  if (validSelectorUsername && validSelectorPassword) return { username: selectorUsername, role: 'selector' }
  return null
}

function getBearerToken(request) {
  const authorization = request.headers.get('Authorization') || ''
  return authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
}

async function readJsonBody(request, maxBytes = 40 * 1024 * 1024) {
  const declaredSize = Number(request.headers.get('Content-Length') || 0)
  if (declaredSize > maxBytes) throw new Error('The request is too large.')
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('The request is too large.')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('The request body must be valid JSON.')
  }
}

function validateChallenges(value) {
  if (!Array.isArray(value) || value.length > MAX_CHALLENGES) throw new Error(`Challenges must be an array of no more than ${MAX_CHALLENGES} entries.`)
  const ids = new Set()
  const imagePaths = new Set()
  let activeCount = 0
  for (const [index, row] of value.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`Challenge ${index + 1} must be an object.`)
    if (typeof row.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(row.id)) throw new Error(`Challenge ${index + 1} needs a lowercase, unique ID using letters, numbers, and hyphens.`)
    if (ids.has(row.id)) throw new Error(`Challenge ID “${row.id}” is duplicated.`)
    ids.add(row.id)
    if (typeof row.image !== 'string' || !/^images\/[a-z0-9][a-z0-9._-]{0,159}\.(?:jpe?g|png|webp)$/i.test(row.image)) throw new Error(`Challenge “${row.id}” must reference a JPG, PNG, or WebP file directly inside images/.`)
    imagePaths.add(row.image.slice('images/'.length))
    for (const field of ['alt', 'caption', 'photoNote', 'title', 'category', 'date', 'place', 'description']) {
      if (typeof row[field] !== 'string' || !row[field].trim() || row[field].length > (field === 'description' ? 4000 : 500)) throw new Error(`Challenge “${row.id}” has an empty or overlong ${field} field.`)
    }
    if (!Number.isFinite(row.lat) || row.lat < -90 || row.lat > 90 || !Number.isFinite(row.lng) || row.lng < -180 || row.lng > 180) throw new Error(`Challenge “${row.id}” has invalid coordinates.`)
    if (!Number.isFinite(Date.parse(row.date))) throw new Error(`Challenge “${row.id}” has an invalid date.`)
    if (row.active !== undefined && typeof row.active !== 'boolean') throw new Error(`Challenge “${row.id}” has an invalid active flag.`)
    if (row.active !== false) activeCount += 1
  }
  if (activeCount < 5) throw new Error('Keep at least five active challenges so the five-round game remains playable.')
  return imagePaths
}

function decodeBase64(value) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('An uploaded image has invalid base64 data.')
  const binary = atob(value)
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('Each image must be 6 MB or smaller.')
  return bytes
}

function isAllowedImage(bytes, filename) {
  const extension = filename.split('.').pop().toLowerCase()
  if (extension === 'jpg' || extension === 'jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (extension === 'png') return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)
  if (extension === 'webp') return String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP'
  return false
}

function decodeUtf8Base64(value) {
  const binary = atob(value.replace(/\s/g, ''))
  return new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)))
}

async function githubRequest(env, path, options = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ChronoScopeAtlas-Admin',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  const result = response.status === 204 ? null : await response.json().catch(() => null)
  if (!response.ok) {
    const detail = typeof result?.message === 'string' ? result.message : `GitHub returned HTTP ${response.status}.`
    throw new Error(detail)
  }
  return result
}

function repoPath(env, path) {
  return `/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/${path}`
}

async function loadSourceChallenges(env) {
  const branch = encodeURIComponent(env.SOURCE_BRANCH || 'main')
  const file = await githubRequest(env, `${repoPath(env, 'contents')}/${JSON_PATH}?ref=${branch}`)
  if (file?.encoding !== 'base64' || typeof file.content !== 'string') throw new Error('Could not read the source challenge archive from GitHub.')
  const parsed = JSON.parse(decodeUtf8Base64(file.content))
  if (!Array.isArray(parsed)) throw new Error('The source challenge archive is not a JSON array.')
  return parsed
}

async function makeBlob(env, content, encoding = 'utf-8') {
  return githubRequest(env, `${repoPath(env, 'git/blobs')}`, {
    method: 'POST',
    body: JSON.stringify({ content, encoding }),
  })
}

async function commitBranch(env, branchName, mutations, message) {
  const branch = encodeURIComponent(branchName)
  const ref = await githubRequest(env, `${repoPath(env, `git/ref/heads/${branch}`)}`)
  const parentSha = ref?.object?.sha
  if (!parentSha) throw new Error(`Could not find the “${branchName}” branch.`)
  const parent = await githubRequest(env, `${repoPath(env, `git/commits/${parentSha}`)}`)
  const treeEntries = []
  for (const mutation of mutations) {
    if (mutation.remove) {
      treeEntries.push({ path: mutation.path, mode: '100644', type: 'blob', sha: null })
    } else {
      const blob = await makeBlob(env, mutation.content, mutation.encoding)
      treeEntries.push({ path: mutation.path, mode: '100644', type: 'blob', sha: blob.sha })
    }
  }
  const tree = await githubRequest(env, `${repoPath(env, 'git/trees')}`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: parent.tree.sha, tree: treeEntries }),
  })
  const commit = await githubRequest(env, `${repoPath(env, 'git/commits')}`, {
    method: 'POST',
    body: JSON.stringify({ message, tree: tree.sha, parents: [parentSha] }),
  })
  await githubRequest(env, `${repoPath(env, `git/refs/heads/${branch}`)}`, {
    method: 'PATCH',
    body: JSON.stringify({ sha: commit.sha, force: false }),
  })
}

async function loadArchive(env) {
  if (env.ARCHIVE) {
    const stored = await env.ARCHIVE.get(KV_CHALLENGES_KEY, 'json')
    if (Array.isArray(stored)) return stored
  }
  return loadSourceChallenges(env)
}

async function loadEdition(env, code) {
  if (!env.ARCHIVE) return null
  return await env.ARCHIVE.get(`${KV_EDITION_PREFIX}${code}`, 'json')
}

async function listEditionRecords(env) {
  if (!env.ARCHIVE) return []
  const codes = await env.ARCHIVE.get(KV_EDITIONS_KEY, 'json')
  if (!Array.isArray(codes)) return []
  const editions = await Promise.all(codes.map((code) => loadEdition(env, code)))
  return editions.filter((edition) => edition && typeof edition === 'object')
}

async function saveEdition(env, submitted, existingCode = null) {
  if (!env.ARCHIVE) throw new Error('Edition management needs the ARCHIVE KV binding.')
  const name = typeof submitted?.name === 'string' ? submitted.name.trim() : ''
  const code = typeof submitted?.code === 'string' ? submitted.code.trim().toUpperCase() : ''
  const challengeIds = submitted?.challengeIds
  if (name.length < 2 || name.length > 80) throw new Error('Edition name must be between 2 and 80 characters.')
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error('Edition code must contain exactly 6 letters or numbers.')
  if (existingCode && existingCode !== code) throw new Error('Edition code cannot be changed.')
  if (!Array.isArray(challengeIds) || challengeIds.length !== 5 || challengeIds.some((id) => typeof id !== 'string')) throw new Error('An edition must contain exactly 5 challenge IDs.')
  if (new Set(challengeIds).size !== 5) throw new Error('An edition cannot contain duplicate challenge IDs.')
  const archive = await loadArchive(env)
  const validIds = new Map(archive.filter((challenge) => challenge.active !== false).map((challenge) => [challenge.id, challenge]))
  if (challengeIds.some((id) => !validIds.has(id))) throw new Error('Every edition challenge must be an existing active event.')
  const oldEdition = await loadEdition(env, code)
  const edition = {
    code,
    name,
    challengeIds,
    leaderboardVersion: oldEdition?.leaderboardVersion || null,
  }
  const codes = await env.ARCHIVE.get(KV_EDITIONS_KEY, 'json')
  const nextCodes = Array.isArray(codes) ? [...codes] : []
  if (!nextCodes.includes(code)) nextCodes.push(code)
  await env.ARCHIVE.put(`${KV_EDITION_PREFIX}${code}`, JSON.stringify(edition))
  await env.ARCHIVE.put(KV_EDITIONS_KEY, JSON.stringify(nextCodes))
  return edition
}

async function loadLeaderboardEntries(env, scope) {
  if (!env.ARCHIVE) return []
  const entries = await env.ARCHIVE.get(`${KV_LEADERBOARD_PREFIX}${scope}`, 'json')
  return Array.isArray(entries) ? entries : []
}

async function saveLeaderboardEntry(env, scope, entry) {
  if (!env.ARCHIVE) throw new Error('Shared leaderboards need the ARCHIVE KV binding.')
  if (!entry || typeof entry !== 'object') throw new Error('Invalid leaderboard entry.')
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  const family = typeof entry.family === 'string' ? entry.family : ''
  const score = Number(entry.score)
  const secondsTaken = Number(entry.secondsTaken)
  const validFamilies = ['Dimoo', 'Hirono', 'Miffy', 'Mofusand', 'Peach Riot', 'Smiski']
  if (name.length < 1 || name.length > 28) throw new Error('Player name must be between 1 and 28 characters.')
  if (!validFamilies.includes(family)) throw new Error('Invalid family.')
  if (!Number.isFinite(score) || score < 0 || score > 5000) throw new Error('Invalid score.')
  if (!Number.isFinite(secondsTaken) || secondsTaken < 0 || secondsTaken > 300) throw new Error('Invalid time.')

  const previous = await loadLeaderboardEntries(env, scope)
  const identity = `${name.toLocaleLowerCase()}|${family}`
  const oldEntry = previous.find((item) => `${String(item.name).toLocaleLowerCase()}|${item.family}` === identity)
  const next = previous.filter((item) => `${String(item.name).toLocaleLowerCase()}|${item.family}` !== identity)
  if (!oldEntry || score > oldEntry.score || (score === oldEntry.score && secondsTaken < oldEntry.secondsTaken)) {
    next.push({ name, family, score, secondsTaken })
  } else {
    next.push(oldEntry)
  }
  next.sort((a, b) => b.score - a.score || a.secondsTaken - b.secondsTaken)
  await env.ARCHIVE.put(`${KV_LEADERBOARD_PREFIX}${scope}`, JSON.stringify(next.slice(0, 100)))
  return next.slice(0, 100)
}

async function deleteEdition(env, code) {
  if (!env.ARCHIVE) throw new Error('Edition management needs the ARCHIVE KV binding.')
  if (!await loadEdition(env, code)) throw new Error('Edition not found.')
  await env.ARCHIVE.delete(`${KV_EDITION_PREFIX}${code}`)
  const codes = await env.ARCHIVE.get(KV_EDITIONS_KEY, 'json')
  if (Array.isArray(codes)) await env.ARCHIVE.put(KV_EDITIONS_KEY, JSON.stringify(codes.filter((item) => item !== code)))
}

function contentTypeFor(name) {
  const extension = name.split('.').pop().toLowerCase()
  return extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg'
}

async function serveImage(request, env, origin, name) {
  let body = env.ARCHIVE ? await env.ARCHIVE.get(`${KV_IMAGE_PREFIX}${name}`, 'arrayBuffer') : null
  if (!body) {
    // Photos published before KV was enabled live only in the repository.
    const upstream = await fetch(`https://raw.githubusercontent.com/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/${encodeURIComponent(env.SOURCE_BRANCH || 'main')}/${IMAGE_PREFIX}${name}`)
    if (!upstream.ok) return response({ error: 'Image not found.' }, 404, origin, env)
    body = await upstream.arrayBuffer()
  }
  const headers = new Headers({ 'Content-Type': contentTypeFor(name), 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff' })
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)
  if (origin && allowedOrigins.includes(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Vary', 'Origin')
  }
  return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers })
}

async function saveArchive(env, submitted) {
  const challenges = submitted?.challenges
  const referencedImages = validateChallenges(challenges)
  const oldChallenges = await loadArchive(env)
  const oldImageNames = new Set(oldChallenges.filter((row) => typeof row?.image === 'string' && row.image.startsWith('images/')).map((row) => row.image.slice('images/'.length)))
  const uploads = submitted?.uploads
  if (!Array.isArray(uploads) || uploads.length > MAX_UPLOADS) throw new Error(`Upload no more than ${MAX_UPLOADS} images per save.`)
  const uploadByName = new Map()
  const uploadBytes = new Map()
  let totalBytes = 0
  for (const upload of uploads) {
    if (!upload || typeof upload.name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,159}\.(?:jpe?g|png|webp)$/i.test(upload.name)) throw new Error('Image filenames may contain only letters, numbers, dots, underscores, and hyphens, with a JPG, PNG, or WebP extension.')
    if (uploadByName.has(upload.name)) throw new Error(`Image “${upload.name}” was uploaded more than once.`)
    const bytes = decodeBase64(upload.base64)
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) throw new Error('The total image upload per save must be 24 MB or smaller.')
    if (!isAllowedImage(bytes, upload.name)) throw new Error(`Image “${upload.name}” does not match its file extension or is not a supported image.`)
    uploadByName.set(upload.name, upload.base64)
    uploadBytes.set(upload.name, bytes)
  }
  for (const name of referencedImages) {
    if (!oldImageNames.has(name) && !uploadByName.has(name)) throw new Error(`Upload “${name}” before referencing it in a challenge.`)
  }
  for (const name of uploadByName.keys()) {
    if (!referencedImages.has(name)) throw new Error(`Uploaded image “${name}” is not used by any challenge.`)
  }

  const jsonContent = `${JSON.stringify(challenges, null, 2)}\n`
  const deletedImages = [...oldImageNames].filter((name) => !referencedImages.has(name))
  const sourceMutations = [{ path: JSON_PATH, content: jsonContent, encoding: 'utf-8' }]
  const pagesMutations = [{ path: PAGES_JSON_PATH, content: jsonContent, encoding: 'utf-8' }]
  for (const [name, base64] of uploadByName) {
    sourceMutations.push({ path: `${IMAGE_PREFIX}${name}`, content: base64, encoding: 'base64' })
    pagesMutations.push({ path: `${PAGES_IMAGE_PREFIX}${name}`, content: base64, encoding: 'base64' })
  }
  for (const name of deletedImages) {
    sourceMutations.push({ path: `${IMAGE_PREFIX}${name}`, remove: true })
    pagesMutations.push({ path: `${PAGES_IMAGE_PREFIX}${name}`, remove: true })
  }
  const timestamp = new Date().toISOString().slice(0, 10)
  if (env.ARCHIVE) {
    // Photos first, so the live JSON never references a missing image.
    for (const [name, bytes] of uploadBytes) await env.ARCHIVE.put(`${KV_IMAGE_PREFIX}${name}`, bytes)
    await env.ARCHIVE.put(KV_CHALLENGES_KEY, jsonContent)
    for (const name of deletedImages) await env.ARCHIVE.delete(`${KV_IMAGE_PREFIX}${name}`)
  }
  const result = { count: challenges.length, uploaded: uploadByName.size, removedImages: deletedImages.length }
  try {
    await commitBranch(env, env.SOURCE_BRANCH || 'main', sourceMutations, `Admin: update challenge archive (${timestamp})`)
    await commitBranch(env, env.PAGES_BRANCH || 'gh-pages', pagesMutations, `Admin: publish challenge archive (${timestamp})`)
  } catch (error) {
    // With KV the archive is already live; a failed repository backup must not hide that.
    if (!env.ARCHIVE) throw error
    result.warning = `Live now, but the GitHub backup failed: ${error instanceof Error ? error.message : 'unknown error'}`
  }
  return result
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || ''
    const path = new URL(request.url).pathname
    if (request.method === 'OPTIONS') {
      const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)
      if (origin && !allowedOrigins.includes(origin)) return response({ error: 'Origin not allowed.' }, 403, '', env)
      return new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Origin': origin,
        'Vary': 'Origin',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600',
      } })
    }
    if (origin && !(env.ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).includes(origin)) {
      return response({ error: 'Origin not allowed.' }, 403, '', env)
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && path === '/api/challenges') {
      const stored = env.ARCHIVE ? await env.ARCHIVE.get(KV_CHALLENGES_KEY, 'json') : null
      return response({ challenges: Array.isArray(stored) ? stored : null }, 200, origin, env)
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && path === '/api/leaderboard-version') {
      const version = env.ARCHIVE ? await env.ARCHIVE.get(KV_LEADERBOARD_VERSION_KEY) : null
      return response({ version }, 200, origin, env)
    }
    if (request.method === 'GET' && path === '/api/editions') {
      try {
        const editions = await listEditionRecords(env)
        return response({ editions: editions.map(({ leaderboardVersion, ...edition }) => edition) }, 200, origin, env)
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : 'Could not load editions.' }, 502, origin, env)
      }
    }
    const editionMatch = /^\/api\/editions\/([A-Za-z0-9]{6})$/.exec(path)
    if (request.method === 'GET' && editionMatch) {
      const edition = await loadEdition(env, editionMatch[1].toUpperCase())
      if (!edition) return response({ error: 'Edition not found.' }, 404, origin, env)
      const archive = await loadArchive(env)
      const challengeById = new Map(archive.map((challenge) => [challenge.id, challenge]))
      const challenges = edition.challengeIds.map((id) => challengeById.get(id)).filter(Boolean)
      if (challenges.length !== 5) return response({ error: 'This edition has an incomplete challenge assortment.' }, 409, origin, env)
      return response({ edition: { code: edition.code, name: edition.name, leaderboardVersion: edition.leaderboardVersion, challenges } }, 200, origin, env)
    }

    const publicLeaderboardMatch = /^\/api\/leaderboards\/((?:general)|(?:[A-Za-z0-9]{6}))$/.exec(path)
    if (publicLeaderboardMatch) {
      const scope = publicLeaderboardMatch[1].toLowerCase() === 'general' ? 'general' : publicLeaderboardMatch[1].toUpperCase()
      if (scope !== 'general' && !await loadEdition(env, scope)) return response({ error: 'Edition not found.' }, 404, origin, env)
      if (request.method === 'GET') return response({ entries: await loadLeaderboardEntries(env, scope) }, 200, origin, env)
      if (request.method === 'POST') {
        try {
          const body = await readJsonBody(request, 8 * 1024)
          return response({ entries: await saveLeaderboardEntry(env, scope, body) }, 200, origin, env)
        } catch (error) {
          return response({ error: error instanceof Error ? error.message : 'Could not save leaderboard entry.' }, 400, origin, env)
        }
      }
    }
    const imageMatch = /^\/api\/images\/([a-z0-9][a-z0-9._-]{0,159}\.(?:jpe?g|png|webp))$/i.exec(path)
    if ((request.method === 'GET' || request.method === 'HEAD') && imageMatch) {
      try {
        return await serveImage(request, env, origin, imageMatch[1])
      } catch {
        return response({ error: 'Could not load that image.' }, 502, origin, env)
      }
    }
    if (!env.ADMIN_USERNAME || !env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16 || !env.ADMIN_SESSION_SECRET || env.ADMIN_SESSION_SECRET.length < 32 || !env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO) {
      return response({ error: 'Admin API is not fully configured.' }, 503, origin, env)
    }

    if (request.method === 'POST' && path === '/api/admin/login') {
      try {
        if (env.LOGIN_LIMITER) {
          const limit = await env.LOGIN_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' })
          if (!limit.success) return response({ error: 'Too many sign-in attempts. Wait a minute and try again.' }, 429, origin, env)
        }
        const body = await readJsonBody(request, 8 * 1024)
        const account = await authenticateAccount(String(body?.username ?? ''), String(body?.password ?? ''), env)
        if (!account) return response({ error: 'Username or password is incorrect.' }, 401, origin, env)
        return response({ token: await createToken(account.username, account.role, env.ADMIN_SESSION_SECRET), role: account.role, expiresIn: TOKEN_LIFETIME_SECONDS }, 200, origin, env)
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : 'Login failed.' }, 400, origin, env)
      }
    }

    if (request.method === 'GET' && path === '/api/admin/challenges') {
      if (!await verifyToken(getBearerToken(request), env)) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      try {
        return response({ challenges: await loadArchive(env) }, 200, origin, env)
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : 'Could not load challenges.' }, 502, origin, env)
      }
    }

    if (request.method === 'PUT' && path === '/api/admin/challenges') {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'admin') return response({ error: 'Only the admin account can modify events.' }, 403, origin, env)
      try {
        const body = await readJsonBody(request)
        return response({ saved: await saveArchive(env, body) }, 200, origin, env)
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : 'Could not save the challenge archive.' }, 400, origin, env)
      }
    }

    if (request.method === 'POST' && path === '/api/admin/leaderboard/reset') {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'selector') return response({ error: 'Only the selector account can reset leaderboards.' }, 403, origin, env)
      if (!env.ARCHIVE) return response({ error: 'Resetting the leaderboard needs the ARCHIVE KV binding. Redeploy the Worker with it enabled.' }, 503, origin, env)
      const version = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
      await env.ARCHIVE.put(KV_LEADERBOARD_VERSION_KEY, version)
      await env.ARCHIVE.delete(`${KV_LEADERBOARD_PREFIX}general`)
      return response({ version }, 200, origin, env)
    }

    if (request.method === 'GET' && path === '/api/admin/editions') {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'selector') return response({ error: 'Only the selector account can manage editions.' }, 403, origin, env)
      return response({ editions: await listEditionRecords(env) }, 200, origin, env)
    }

    if (request.method === 'POST' && path === '/api/admin/editions') {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'selector') return response({ error: 'Only the selector account can manage editions.' }, 403, origin, env)
      try {
        const body = await readJsonBody(request)
        return response({ edition: await saveEdition(env, body) }, 200, origin, env)
      } catch (error) {
        return response({ error: error instanceof Error ? error.message : 'Could not create edition.' }, 400, origin, env)
      }
    }

    const editionAdminMatch = /^\/api\/admin\/editions\/([A-Za-z0-9]{6})$/.exec(path)
    if (editionAdminMatch) {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'selector') return response({ error: 'Only the selector account can manage editions.' }, 403, origin, env)
      const code = editionAdminMatch[1].toUpperCase()
      if (request.method === 'PUT') {
        try {
          const body = await readJsonBody(request)
          return response({ edition: await saveEdition(env, body, code) }, 200, origin, env)
        } catch (error) {
          return response({ error: error instanceof Error ? error.message : 'Could not update edition.' }, 400, origin, env)
        }
      }
      if (request.method === 'DELETE') {
        try {
          await deleteEdition(env, code)
          return response({ deleted: code }, 200, origin, env)
        } catch (error) {
          return response({ error: error instanceof Error ? error.message : 'Could not delete edition.' }, 400, origin, env)
        }
      }
    }

    const editionResetMatch = /^\/api\/admin\/editions\/([A-Za-z0-9]{6})\/reset$/.exec(path)
    if (request.method === 'POST' && editionResetMatch) {
      const account = await verifyAccount(getBearerToken(request), env)
      if (!account) return response({ error: 'Admin session expired. Please sign in again.' }, 401, origin, env)
      if (account.role !== 'selector') return response({ error: 'Only the selector account can reset leaderboards.' }, 403, origin, env)
      if (!env.ARCHIVE) return response({ error: 'Edition reset needs the ARCHIVE KV binding.' }, 503, origin, env)
      const code = editionResetMatch[1].toUpperCase()
      const edition = await loadEdition(env, code)
      if (!edition) return response({ error: 'Edition not found.' }, 404, origin, env)
      edition.leaderboardVersion = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`
      await env.ARCHIVE.put(`${KV_EDITION_PREFIX}${code}`, JSON.stringify(edition))
      await env.ARCHIVE.delete(`${KV_LEADERBOARD_PREFIX}${code}`)
      return response({ version: edition.leaderboardVersion }, 200, origin, env)
    }

    return response({ error: 'Not found.' }, 404, origin, env)
  },
}
