import { formatPrice } from '../presentation'
import type { AnalysisLevel as Level } from '../contract'

export const price = (cents: number) => formatPrice(cents / 100)
export const range = ({ low, high }: Level) => (low === high ? price(low) : price(low) + '–' + price(high))
