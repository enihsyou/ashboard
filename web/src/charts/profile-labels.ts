import type { ProfileDay } from './profile-data'
import { formatInteger, formatPrice } from '../presentation'

export const price = (cents: number) => formatPrice(cents / 100)
export const date = (day: ProfileDay) => day.date.slice(5).replace('-', '/')
export const lots = (value: number) => formatInteger(value) + ' 手'
export const compact = (value: number) => value < 10000 ? lots(value) : (value / 10000).toFixed(2) + ' 万手'
export const pct = (value: number, total: number) => total ? (100 * value / total).toFixed(1) + '%' : '—'
export const range = (low: number, step: number) => step === 1 ? price(low) : price(low) + '–' + price(low + step - 1)
