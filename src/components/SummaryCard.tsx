import { useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Copy, Check, ExternalLink, ShieldCheck, Shield, Route, Zap,
  ChevronDown, ChevronRight, List, AlertTriangle, RotateCw,
} from 'lucide-react'
import type { InspectionResult } from '@/lib/urlInspector'
import { cn } from '@/lib/utils'
import { formatUrl } from '@/lib/formatUrl'
import { extractTrackingParams, type TrackingParamInfo } from '@/lib/urlCleaner'

interface SummaryCardProps {
  result: InspectionResult
  onRetry: () => void
}

function groupBy<T>(items: T[], keyFn: (item: T) => string): Record<string, T[]> {
  const groups: Record<string, T[]> = {}
  for (const item of items) {
    const key = keyFn(item)
    if (!groups[key]) groups[key] = []
    groups[key].push(item)
  }
  return groups
}

export function SummaryCard({ result, onRetry }: SummaryCardProps) {
  const [copiedFinal, setCopiedFinal] = useState(false)
  const [copiedClean, setCopiedClean] = useState(false)
  const [showTrackingDetails, setShowTrackingDetails] = useState(false)

  const cleanInfo = result.cleanUrl ? formatUrl(result.cleanUrl) : null

  const resolved = result.lookupIssue === null
  const displayFinal = result.finalUrl
  const finalInfo = formatUrl(displayFinal)

  const trackingParams = result.cleanUrl ? extractTrackingParams(result.originalUrl) : []
  const trackingByCategory = groupBy(trackingParams, t => t.category)

  const copyUrl = async (url: string, setter: (v: boolean) => void) => {
    await navigator.clipboard.writeText(url)
    setter(true)
    setTimeout(() => setter(false), 2000)
  }

  const resolverRemaining = result.resolverRemaining

  return (
    <Card className={cn('overflow-hidden', !resolved && 'py-0')}>
      <CardContent className="p-0 divide-y">
        {!resolved && (
          <div role="alert" className="p-4 flex flex-wrap items-center gap-3 bg-amber-500/10">
            <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0" />
            <div className="flex-1 min-w-48 space-y-0.5">
              <p className="text-sm font-medium">Couldn't check the destination</p>
              <p className="text-xs text-muted-foreground">
                {result.lookupIssue} The link may lead somewhere else. Details below are read from the address alone.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RotateCw className="h-3.5 w-3.5" />
              Try again
            </Button>
          </div>
        )}

        {/* Final destination */}
        <div className="p-4 space-y-1.5">
          <div className="flex items-center gap-2">
            <Route className="h-4 w-4 text-muted-foreground" />
            <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              {resolved ? 'Final Destination' : 'Last known address'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-mono truncate flex-1" title={displayFinal}>
              {finalInfo.display}
            </span>
            <div className="flex items-center gap-1 flex-shrink-0">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={() => copyUrl(displayFinal, setCopiedFinal)}
                    className="p-1.5 rounded-md hover:bg-muted transition-colors cursor-pointer"
                  >
                    {copiedFinal ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5 text-muted-foreground" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">Copy URL</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <a
                    href={displayFinal}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p-1.5 rounded-md hover:bg-muted transition-colors"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                  </a>
                </TooltipTrigger>
                <TooltipContent side="top">{resolved ? 'Open in new tab' : 'Open unchecked link in new tab'}</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>

        {/* Stats badges */}
        <div className={resolved ? 'grid grid-cols-4 divide-x' : 'grid grid-cols-2 sm:grid-cols-4'}>
          <div className="p-4 text-center space-y-1">
            <Badge variant={result.totalRedirects > 0 ? 'secondary' : 'outline'} className="gap-1">
              {result.totalRedirects > 0 || !resolved ? <Route className="h-3 w-3" /> : <Zap className="h-3 w-3" />}
              {result.totalRedirects > 0
                ? `${result.totalRedirects} redirect${result.totalRedirects !== 1 ? 's' : ''}${resolved ? '' : ' so far'}`
                : resolved ? 'Direct' : 'Redirects unknown'}
            </Badge>
          </div>
          <div className="p-4 text-center space-y-1">
            <Badge variant={result.totalTiming > 500 ? 'secondary' : 'outline'} className="gap-1">
              <Zap className="h-3 w-3" />
              {result.totalTiming}ms
            </Badge>
          </div>
          <div className="p-4 text-center space-y-1">
            <Badge variant={result.cleanUrl ? 'secondary' : 'outline'} className="gap-1">
              {result.cleanUrl && resolved ? <ShieldCheck className="h-3 w-3 text-green-500" /> : <Shield className="h-3 w-3" />}
              {result.cleanUrl || !resolved ? `${trackingParams.length} trackers` : 'Clean'}
            </Badge>
          </div>
          <div className="p-4 text-center space-y-1">
            <Badge variant={result.resolverUsed ? 'secondary' : 'outline'} className="gap-1">
              <ExternalLink className="h-3 w-3" />
              {result.resolverUsed
                ? resolverRemaining !== null && resolverRemaining !== undefined
                  ? `${resolverRemaining} left`
                  : 'Resolved'
                : result.resolverFailed ? 'Resolver failed' : 'No resolver'}
            </Badge>
          </div>
        </div>

        {/* Tracking params section (when trackers were found) */}
        {trackingParams.length > 0 && (
          <div className="divide-y">
            {/* Clean URL */}
            <div className={cn('p-4 space-y-1.5', resolved && 'bg-green-500/5')}>
              <div className="flex items-center gap-2">
                {resolved ? <ShieldCheck className="h-4 w-4 text-green-500" /> : <Shield className="h-4 w-4 text-muted-foreground" />}
                <span className={cn('text-xs font-medium uppercase tracking-wider', resolved ? 'text-green-600 dark:text-green-400' : 'text-muted-foreground')}>
                  {resolved ? 'Clean URL' : 'Address without trackers'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-mono truncate flex-1" title={cleanInfo!.full}>
                  {cleanInfo!.display}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      onClick={() => copyUrl(cleanInfo!.full, setCopiedClean)}
                      className="p-1.5 rounded-md hover:bg-muted transition-colors cursor-pointer"
                    >
                      {copiedClean ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5 text-muted-foreground" />}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top">{resolved ? 'Copy clean URL' : 'Copy without trackers'}</TooltipContent>
                </Tooltip>
              </div>
            </div>

            {/* Tracking params breakdown */}
            <div>
              <button
                onClick={() => setShowTrackingDetails(!showTrackingDetails)}
                className="w-full flex items-center justify-between px-4 py-3 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <List className="h-3.5 w-3.5" />
                  Stripped {trackingParams.length} tracking parameter{trackingParams.length !== 1 ? 's' : ''}
                </span>
                {showTrackingDetails ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </button>
              {showTrackingDetails && (
                <div className="px-4 pb-3 space-y-2">
                  {Object.entries(trackingByCategory).map(([category, params]) => (
                    <div key={category}>
                      <p className="text-[11px] font-medium text-muted-foreground/70 uppercase tracking-wider mb-1">
                        {category}
                      </p>
                      <div className="space-y-0.5">
                        {params.map((p: TrackingParamInfo) => (
                          <div key={p.param} className="flex items-center gap-2 text-xs font-mono">
                            <span className="text-foreground/60">{p.param}</span>
                            <span className="text-muted-foreground/40">=</span>
                            <span className="text-muted-foreground/70 truncate max-w-[200px]" title={p.value}>
                              {p.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
