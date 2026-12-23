export const minute = 60_000
export const shanghaiOffset = 8 * 3_600_000
export const dayMs = 24 * 60 * minute
export const hundredMillion = 1e8
export const epsilon = 1e-9

export const windowMinutes = { min: 1, max: 60, initial: 5 }
export const breakoutMinutes = 1
export const thresholdCooldown = minute
export const flipConfirmation = minute
export const anomalyLifetime = minute
export const maxClockLead = minute
export const quietAfterOpen = 10 * minute
export const intradayInterval = 2 * minute
export const waiveMinimumAfter = 4 * minute
export const minimumStep = { stock: .003, etf: .002, index: .001, breadth: .005, funding: 3e8 }
export const retracement = { unstable: .5, returned: 1, reversed: 2 }

export const intradayMergeThreshold = 5
export const speechLimit = 20
export const speechSpeed = { min: .75, max: 2.5, step: .05, initial: 1.2 }
export const toastLimit = 3
export const simulationDuration = 15_000
export const dailyRetryDelay = 30_000
export const volumeDefaults = { minutes: 3, multiplier: 5, threshold: 1 }
export const volumeLifetime = minute
export const volumeTolerance = 1e-4
