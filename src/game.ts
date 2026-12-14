export const FAMILIES = ['Dimoo', 'Hirono', 'Miffy', 'Mofusand', 'Peach Riot', 'Smiski'] as const
export type Family = (typeof FAMILIES)[number]

export const MIN_DATE = '2026-09-01T00:00:00'
export const MAX_DATE = '2027-06-01T23:59:00'

export type Challenge = {
  id: string
  image: string
  alt: string
  caption: string
  photoNote: string
  title: string
  category: string
  date: string
  lat: number
  lng: number
  place: string
  description: string
  active?: boolean
}

export type Guess = {
  location: { lat: number; lng: number } | null
  time: Date | null
}

export type RoundResult = {
  location: number
  time: number
  total: number
  distance: number | null
  hours: number | null
  secondsTaken: number
}

export type LeaderboardEntry = {
  name: string
  family: Family
  score: number
  secondsTaken: number
}

export function shuffleChallenges(challenges: Challenge[]): Challenge[] {
  const shuffled = [...challenges]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1))
    ;[shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]]
  }
  return shuffled
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const latDelta = radians(b.lat - a.lat)
  const lngDelta = radians(b.lng - a.lng)
  const value = Math.sin(latDelta / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(lngDelta / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
}

const CAMPUS = { lat: 30.6188, lng: -96.3365 }
const CAMPUS_WIDTH_KM = 5
const AUSTIN = { lat: 30.2672, lng: -97.7431 }

// Loss per km is 500 / zeroDistance. A target on campus hits zero after one campus width of error, and the
// allowance grows with the log of the target's distance from campus, doubling (half the loss per km) at Austin.
const LENIENCY_SCALE_KM = distanceKm(CAMPUS, AUSTIN) / (Math.E - 1)

export function getZeroScoreDistanceKm(target: { lat: number; lng: number }): number {
  return CAMPUS_WIDTH_KM * (1 + Math.log(1 + distanceKm(CAMPUS, target) / LENIENCY_SCALE_KM))
}

export function getRoundScore(challenge: Challenge, guess: Guess): Omit<RoundResult, 'secondsTaken'> {
  const distance = guess.location ? distanceKm(guess.location, { lat: challenge.lat, lng: challenge.lng }) : null
  const hours = guess.time ? Math.abs(guess.time.getTime() - new Date(challenge.date).getTime()) / 3600000 : null
  const location = distance === null ? 0 : Math.round(500 * Math.max(0, 1 - distance / getZeroScoreDistanceKm(challenge)))
  const time = hours === null ? 0 : Math.round(500 * Math.max(0, 1 - hours / (24 * 14)))
  return { location, time, total: location + time, distance, hours }
}

export function getTier(score: number): string {
  if (score >= 4000) return 'GOAT'
  if (score >= 3000) return 'Expert'
  if (score >= 2000) return 'Intermediate'
  if (score >= 1000) return 'Practitioner'
  return 'Newbie'
}

export function getSpeedLabel(seconds: number): string {
  if (seconds < 60) return 'Ultrafast'
  if (seconds < 120) return 'Rapid'
  if (seconds < 180) return 'Swift'
  if (seconds < 240) return 'Thoughtful'
  return 'Steady'
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds))
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

export function formatMoment(date: Date): string {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}

export function dateToInputValue(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function leaderboardKey(scope: string): string {
  return scope === 'general' ? 'chronoscapeatlas-leaderboard-v1' : `chronoscapeatlas-edition-${scope}-leaderboard-v1`
}

export function loadLeaderboard(scope = 'general'): LeaderboardEntry[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(leaderboardKey(scope)) ?? '[]')
    return Array.isArray(data) ? data as LeaderboardEntry[] : []
  } catch {
    return []
  }
}

export function saveLeaderboard(entries: LeaderboardEntry[], scope = 'general'): void {
  try {
    localStorage.setItem(leaderboardKey(scope), JSON.stringify(entries))
  } catch {
    // Keep the game playable when browser storage is unavailable.
  }
}

function leaderboardVersionKey(scope: string): string {
  return scope === 'general' ? 'chronoscapeatlas-leaderboard-version' : `chronoscapeatlas-edition-${scope}-leaderboard-version`
}

// A selector reset publishes a new version; each browser clears only that board when it sees it.
export function applyLeaderboardVersion(version: string | null, scope = 'general'): boolean {
  if (!version) return false
  try {
    if (localStorage.getItem(leaderboardVersionKey(scope)) === version) return false
    localStorage.setItem(leaderboardVersionKey(scope), version)
    localStorage.removeItem(leaderboardKey(scope))
    return true
  } catch {
    return false
  }
}