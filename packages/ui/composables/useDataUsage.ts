import type { DataUsageType } from '~/types'
import type { DataUsageLog } from '~/utils/db'
import { db } from '~/utils/db'

export interface AggregatedData {
  label: string
  upload: number
  download: number
  total: number
  count: number
  // What the label represents (e.g. 'sourceIP', 'host'), used by renderers for
  // kind-specific display transforms.
  kind?: DataUsageType
}

function readDimension(log: DataUsageLog, dimension: DataUsageType): string {
  switch (dimension) {
    case 'sourceIP':
      return log.sourceIP
    case 'host':
      return log.host
    case 'outbound':
      return log.outbound
    case 'process':
      return log.process
    case 'inboundUser':
      return log.inboundUser
  }
}

function aggregateLogs(
  logs: readonly DataUsageLog[],
  keyOf: (log: DataUsageLog) => string,
  options: { kind?: DataUsageType; sortByTotal?: boolean } = {},
): AggregatedData[] {
  const map = new Map<string, AggregatedData>()
  for (const log of logs) {
    const label = keyOf(log)
    const existing = map.get(label)
    if (existing) {
      existing.upload += log.upload
      existing.download += log.download
      existing.total += log.upload + log.download
      existing.count += 1
    } else {
      map.set(label, {
        label,
        ...(options.kind ? { kind: options.kind } : {}),
        upload: log.upload,
        download: log.download,
        total: log.upload + log.download,
        count: 1,
      })
    }
  }
  const result = Array.from(map.values())
  if (options.sortByTotal) {
    result.sort((a, b) => b.total - a.total)
  }
  return result
}

export const useDataUsage = () => {
  const getAggregatedData = async (
    type: DataUsageType,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    return aggregateLogs(logs, (log) => readDimension(log, type), {
      kind: type,
    })
  }

  const getSubStatsByHost = async (
    dimension: Exclude<DataUsageType, 'host'>,
    label: string,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    const filtered = logs.filter(
      (log) => readDimension(log, dimension) === label,
    )
    return aggregateLogs(filtered, (log) => log.host, {
      kind: 'host',
      sortByTotal: true,
    })
  }

  const getProxyStatsByHost = async (
    dimension: DataUsageType,
    parentLabel: string,
    host: string,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    const filtered = logs.filter(
      (log) =>
        log.host === host && readDimension(log, dimension) === parentLabel,
    )
    return aggregateLogs(filtered, (log) => log.outbound, {
      kind: 'outbound',
      sortByTotal: true,
    })
  }

  const getDevicesByHost = async (
    host: string,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    const filtered = logs.filter((log) => log.host === host)
    return aggregateLogs(filtered, (log) => log.sourceIP, {
      kind: 'sourceIP',
      sortByTotal: true,
    })
  }

  const getDevicesByProxyAndHost = async (
    proxy: string,
    host: string,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    const filtered = logs.filter(
      (log) => log.outbound === proxy && log.host === host,
    )
    return aggregateLogs(filtered, (log) => log.sourceIP, {
      kind: 'sourceIP',
      sortByTotal: true,
    })
  }

  const getHostDetailStats = async (
    host: string,
    startTime: number,
    endTime: number,
  ): Promise<AggregatedData[]> => {
    const logs = await db.query(startTime, endTime)
    const filtered = logs.filter((log) => log.host === host)
    return aggregateLogs(
      filtered,
      (log) => `${log.sourceIP} → ${log.outbound}`,
      { sortByTotal: true },
    )
  }

  const getTrafficTrend = async (
    startTime: number,
    endTime: number,
    bucketSizeMs: number,
  ): Promise<{ timestamp: number; upload: number; download: number }[]> => {
    const logs = await db.query(startTime, endTime)
    const buckets = new Map<number, { upload: number; download: number }>()

    for (let t = startTime; t <= endTime; t += bucketSizeMs) {
      const bucketStart = Math.floor(t / bucketSizeMs) * bucketSizeMs
      buckets.set(bucketStart, { upload: 0, download: 0 })
    }

    for (const log of logs) {
      const bucketStart =
        Math.floor(log.timestamp / bucketSizeMs) * bucketSizeMs
      const bucket = buckets.get(bucketStart)
      if (bucket) {
        bucket.upload += log.upload
        bucket.download += log.download
      }
    }

    return Array.from(buckets.entries())
      .map(([timestamp, data]) => ({
        timestamp,
        ...data,
      }))
      .sort((a, b) => a.timestamp - b.timestamp)
  }

  return {
    getAggregatedData,
    getSubStatsByHost,
    getProxyStatsByHost,
    getDevicesByHost,
    getDevicesByProxyAndHost,
    getHostDetailStats,
    getTrafficTrend,
  }
}
