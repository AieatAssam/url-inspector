import { useState } from 'react'
import type { InspectionResult } from '@/lib/urlInspector'
import { SummaryCard } from './SummaryCard'
import { RedirectChain } from './RedirectChain'
import { OgPreview } from './OgPreview'

interface ResultDisplayProps {
  result: InspectionResult
  onRetry: () => void
}

export function ResultDisplay({ result, onRetry }: ResultDisplayProps) {
  const [chainExpanded, setChainExpanded] = useState(false)

  const resolved = result.lookupIssue === null

  return (
    <div className="space-y-4 animate-in fade-in slide-in-from-top-2 duration-300">
      {/* OG Preview for the final destination */}
      {resolved && <OgPreview url={result.finalUrl} />}

      <SummaryCard result={result} onRetry={onRetry} />
      <RedirectChain
        hops={result.hops}
        resolved={resolved}
        expanded={chainExpanded}
        onToggleExpanded={() => setChainExpanded(!chainExpanded)}
      />
    </div>
  )
}
