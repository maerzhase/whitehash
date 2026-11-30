"use client"

import {
  CURATED_PROJECT_EXAMPLES,
  type CuratedProjectExample,
  type ProjectRef,
  parseRef,
  type TokenRef,
  tokenKey,
  type WhitehashToken,
} from "@whitehash/chain-reader"
import { registerOnchfsWorker } from "@whitehash/onchfs-sw"
import { useProject, useWalletTokens, useWhitehash } from "@whitehash/react"
import {
  Artwork,
  Button,
  ProjectGallery,
  Skeleton,
  Spinner,
  TokenDetails,
  Tooltip,
  WalletGallery,
  WhitehashProvider,
} from "@whitehash/ui"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { type CSSProperties, useEffect, useRef, useState } from "react"
import { CodeBlock, DocsPage, DocsShell, SiteHeader } from "./components/docs-chrome"
import {
  API_ENTRIES,
  ApiDocPage,
  CONTRAPUNTOS_TOKEN,
  GuidePage,
  SAMPLE_TOKEN,
} from "./docs-content"
import { DOC_NAV } from "./docs-navigation"
import { MarketDemo } from "./market-demo"
import { siteConfig } from "./site-config"
import { UnderstandPage } from "./understand-content"
import { Variations } from "./variations-demo"

type Route =
  | { name: "home" }
  | { name: "api"; slug: string }
  | { name: "guide"; slug: string }
  | { name: "understand"; slug: string }
  | { name: "project"; ref: ProjectRef }
  | { name: "wallet"; address: string }
  | { name: "token"; address: string; key: string }
  | { name: "direct-token"; ref: TokenRef }

function parsePath(pathname: string, search: URLSearchParams): Route {
  const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent)
  if (parts[0] === "docs" && parts[1]) return { name: "api", slug: parts[1] }
  if (parts[0] === "guide" && parts[1]) return { name: "guide", slug: parts[1] }
  if (parts[0] === "understand" && parts[1]) return { name: "understand", slug: parts[1] }
  if (parts[0] === "p" && parts[1] && parts[2])
    return {
      name: "project",
      ref: { type: "project", chain: parts[1] as ProjectRef["chain"], id: parts[2] },
    }
  if (parts[0] === "w" && parts[1]) {
    const address = parts[1]
    if (parts[2] === "t" && parts[3] && parts[4] && parts[5])
      return { name: "token", address, key: `${parts[3]}/${parts[4]}/${parts[5]}` }
    return { name: "wallet", address }
  }
  const project = search.get("project")
  if (project) {
    try {
      return { name: "project", ref: parseRef(project, "project") }
    } catch {
      /* Invalid input lands on home. */
    }
  }
  const directToken = search.get("tokenRef")
  if (directToken) {
    try {
      return { name: "direct-token", ref: parseRef(directToken, "token") }
    } catch {
      /* Invalid input lands on home. */
    }
  }
  const wallet = search.get("wallet")
  const token = search.get("token")
  if (wallet && token) return { name: "token", address: wallet, key: token }
  if (wallet) return { name: "wallet", address: wallet }
  return { name: "home" }
}

const segment = (value: string) => encodeURIComponent(value)
const walletPath = (address: string) => `/?wallet=${segment(address)}`
const tokenPath = (token: WhitehashToken, address: string) =>
  `/?wallet=${segment(address)}&token=${segment(tokenKey(token))}`

export function App() {
  useEffect(() => {
    void registerOnchfsWorker().catch(error => console.warn("onchfs worker unavailable", error))
  }, [])
  return (
    <WhitehashProvider config={siteConfig}>
      <DocsApp />
    </WhitehashProvider>
  )
}

function DocsApp() {
  const pathname = usePathname()
  const router = useRouter()
  const search = useSearchParams()
  const route = parsePath(pathname, search)
  const navigate = (to: string) => {
    router.push(to)
    window.scrollTo(0, 0)
  }

  const address = route.name === "wallet" || route.name === "token" ? route.address : null
  const wallet = useWalletTokens(address)

  const docsRoute = route.name === "api" || route.name === "guide" || route.name === "understand"
  return (
    <div className="min-h-screen bg-canvas text-fg">
      <SiteHeader
        actions={
          <>
            <Button variant="ghost" size="sm" render={<Link href="/guide/getting-started" />}>
              Docs
            </Button>
            {address ? (
              <Button variant="ghost" size="sm" onClick={wallet.refresh} disabled={wallet.loading}>
                {wallet.loading ? <Spinner className="size-3.5" /> : null}Refresh
              </Button>
            ) : null}
          </>
        }
      />

      {docsRoute ? (
        <DocsShell items={DOC_NAV} currentHref={pathname}>
          {route.name === "api" ? (
            <ApiDocPage
              entry={API_ENTRIES.find(entry => entry.slug === route.slug) ?? API_ENTRIES[0]!}
            />
          ) : route.name === "understand" ? (
            <UnderstandPage slug={route.slug} />
          ) : (
            <>
              <GuidePage slug={route.slug} />
              {route.slug === "variations" ? (
                <DocsPage>
                  <Variations token={SAMPLE_TOKEN} />
                </DocsPage>
              ) : null}
            </>
          )}
        </DocsShell>
      ) : (
        <main>
          {route.name === "home" ? <HomePage /> : null}
          <div className="mx-auto max-w-[1200px] px-4 pb-24 sm:px-6">
            {route.name === "project" ? (
              <ProjectRoute projectRef={route.ref} onBack={() => navigate("/")} />
            ) : null}
            {route.name === "wallet" && wallet.state ? (
              <WalletGallery.Content
                address={wallet.state.address}
                state={wallet.state}
                loading={wallet.loading}
                onOpenToken={token => navigate(tokenPath(token, wallet.state!.address))}
              />
            ) : null}
            {route.name === "token" && wallet.state ? (
              <TokenRoute
                tokenKeyWanted={route.key}
                tokens={wallet.state.tokens}
                loading={wallet.loading}
                onBack={() => navigate(walletPath(route.address))}
              />
            ) : null}
            {route.name === "direct-token" ? (
              <DirectTokenRoute tokenRef={route.ref} onBack={() => navigate("/")} />
            ) : null}
          </div>
        </main>
      )}
    </div>
  )
}

function HomePage() {
  return (
    <>
      <section className="home-hero">
        <div className="hero-inner relative z-10 mx-auto grid min-h-[calc(100svh-3.5rem)] max-w-[1200px] items-center gap-14 px-4 py-16 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:py-20">
          <div className="hero-copy max-w-2xl">
            <div className="mb-7 flex items-center gap-2 font-mono text-xs text-muted">
              <img src="/logo-original.png" alt="" aria-hidden="true" className="h-3 w-auto" />
              <Tooltip.Provider delay={250}>
                <span className="flex flex-wrap items-center gap-x-1">
                  <span>Open source</span>
                  <span aria-hidden>·</span>
                  <Tooltip.Root>
                    <Tooltip.Trigger className="border-b border-dotted border-current bg-transparent p-0 font-[inherit] text-inherit transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-none">
                      3 chains
                    </Tooltip.Trigger>
                    <Tooltip.Content className="whitespace-nowrap font-mono">
                      Tezos · Ethereum · Base
                    </Tooltip.Content>
                  </Tooltip.Root>
                  <span aria-hidden>·</span>
                  <Tooltip.Root>
                    <Tooltip.Trigger className="border-b border-dotted border-current bg-transparent p-0 font-[inherit] text-inherit transition-colors hover:text-fg focus-visible:text-fg focus-visible:outline-none">
                      2 storage systems
                    </Tooltip.Trigger>
                    <Tooltip.Content className="whitespace-nowrap font-mono">
                      IPFS · onchfs
                    </Tooltip.Content>
                  </Tooltip.Root>
                </span>
              </Tooltip.Provider>
            </div>
            <h1 className="font-display text-5xl font-semibold leading-[0.96] tracking-[-0.065em] sm:text-7xl lg:text-[5.25rem]">
              Generative art.
              <br />
              <span className="text-muted">Straight from the source.</span>
            </h1>
            <p className="mt-7 max-w-xl text-base leading-relaxed text-muted sm:text-lg">
              Keep fxhash artwork available without relying on fxhash infrastructure. Preserve a
              token locally as an offline archive, or render it in your own website with the API and
              React components.
            </p>
            <div className="mt-8 flex flex-wrap gap-2">
              <Button render={<Link href="/guide/getting-started" />}>Getting started</Button>
              <Button variant="secondary" render={<a href="#discover" />}>
                Browse art
              </Button>
            </div>
          </div>
          <div className="hero-visual">
            <div className="mb-3 flex items-center justify-between gap-4 text-xs text-muted">
              <span className="truncate">{SAMPLE_TOKEN.name}</span>
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
                {showcaseChainLabel(SAMPLE_TOKEN.chain)}
              </span>
            </div>
            <Artwork.Root token={SAMPLE_TOKEN} className="hero-artwork">
              <Artwork.Image />
              <Artwork.Live />
              <Artwork.PlayButton />
              <Artwork.StatusBadge />
            </Artwork.Root>
          </div>
        </div>
      </section>

      <section className="border-y border-line bg-surface">
        <div className="mx-auto grid max-w-[1200px] divide-y divide-line px-4 sm:px-6 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
          {[
            [
              "01",
              "Preserve",
              "Save a self-contained offline archive with one CLI command, ready to keep and verify.",
            ],
            [
              "02",
              "Integrate",
              "Load and render artwork in your own website, gallery, database, or collection.",
            ],
            [
              "03",
              "Configure",
              "Choose the chains, gateways, indexers, and storage services your project depends on.",
            ],
          ].map(([number, title, copy]) => (
            <div key={number} className="py-9 lg:px-8 first:pl-0 last:pr-0">
              <div className="font-mono text-[11px] text-faint">{number}</div>
              <h2 className="mt-4 text-lg font-medium">{title}</h2>
              <p className="mt-2 text-sm leading-6 text-muted">{copy}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="discover" className="scroll-mt-16 bg-surface">
        <CapabilityShowcase />
      </section>

      <section className="border-t border-line">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-4 py-24 sm:px-6 lg:grid-cols-[.85fr_1.15fr] lg:py-32">
          <div>
            <div className="section-kicker">Preserve art</div>
            <h2 className="text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">
              Token in.
              <br />
              Archive out.
            </h2>
            <p className="mt-5 max-w-md leading-7 text-muted">
              Turn an identity-bearing fxhash token URL into a verified, self-contained offline
              archive. Keep the artwork bytes, metadata, and offline wrapper together.
            </p>
            <p className="mt-4 max-w-md text-sm leading-6 text-faint">
              Add <code>--json</code> when you need a lightweight token index for a hosted website.
              JSON alone is not an offline copy of the artwork.
            </p>
            <Link className="docs-text-link mt-6 inline-block" href="/guide/cli">
              Use the CLI to preserve art →
            </Link>
          </div>
          <CodeBlock
            language="bash"
            code={
              'npx @whitehash/archive \\\n  "https://www.fxhash.xyz/gentk/KT1…-16333" \\\n  --out ./my-artwork\n\n# verify it later\nnpx @whitehash/archive verify ./my-artwork'
            }
          />
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-4 py-24 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:py-32">
          <CodeBlock
            language="tsx"
            code={`const { token } = useToken({
  chain: "tezos:mainnet",
  contract: "KT1…",
  tokenId: "16333",
})

return token && (
  <Artwork.Root token={token}>
    <Artwork.Image />
    <Artwork.Live />
    <Artwork.PlayButton />
  </Artwork.Root>
)`}
          />
          <div>
            <div className="section-kicker">Display art</div>
            <h2 className="mt-4 text-3xl font-semibold tracking-[-0.045em] sm:text-5xl">
              Token in.
              <br />
              Artwork out.
            </h2>
            <p className="mt-5 max-w-md leading-7 text-muted">
              Pass a token’s network, collection address, and edition number. The{" "}
              <code>Artwork</code> component handles the preview, live edition, and status so you
              can put the work on your site without rebuilding the rendering flow.
            </p>
            <p className="mt-4 max-w-md text-sm leading-6 text-faint">
              Starting from a wallet or project? Those discovery APIs return the same{" "}
              <code>WhitehashToken</code>.
            </p>
            <Link className="docs-text-link mt-6 inline-block" href="/guide/getting-started">
              Start building with React →
            </Link>
          </div>
        </div>
      </section>

      <section className="border-t border-line bg-surface">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-4 py-24 sm:px-6 lg:grid-cols-[.95fr_1.05fr] lg:py-32">
          <div>
            <div className="section-kicker">Capture art</div>
            <h2 className="mt-4 text-3xl font-semibold tracking-[-0.045em] sm:text-5xl">
              Artwork URL in.
              <br />
              Pixels out.
            </h2>
            <p className="mt-5 max-w-md leading-7 text-muted">
              The capture engine runs the original generator in a controlled browser session and
              returns a repeatable PNG or GIF with its declared traits.
            </p>
            <p className="mt-4 max-w-md text-sm leading-6 text-faint">
              Run it with local Chrome in development, serverless Chromium on functions, or an
              isolated remote browser. Add storage and per-key locks only when your endpoint needs
              them.
            </p>
            <Link className="docs-text-link mt-7 inline-block" href="/guide/capture">
              Build a capture endpoint →
            </Link>
          </div>
          <CodeBlock
            language="tsx"
            code={`const result = await capture({
  url: seededArtworkUrl,
  browser: localProvider({ useGl: "egl" }),
  allowlist: ["https://art.example/"],
  settings: {
    mode: CaptureMode.VIEWPORT,
    resolution: { x: 1024, y: 1024 },
    triggerMode: CaptureTriggerMode.FN_TRIGGER,
  },
})

result.image       // PNG or GIF
result.features    // declared token traits
result.triggeredBy // event, console, or delay`}
          />
        </div>
      </section>

      <section className="border-t border-line bg-surface">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-4 py-24 sm:px-6 lg:grid-cols-[1.05fr_.95fr] lg:py-32">
          <CodeBlock
            language="tsx"
            code={
              '// Browser\nresolver: { onchfs: { mode: "service-worker" } }\n\n// Your own endpoint\nresolver: {\n  onchfs: { mode: "proxy", baseUrl: "https://example.com/onchfs" }\n}'
            }
          />
          <div>
            <div className="section-kicker">Onchain Art</div>
            <h2 className="mt-4 text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">
              Onchfs.
              <br />
              <span className="text-muted">Onscrn.</span>
            </h2>
            <p className="mt-5 max-w-md leading-7 text-muted">
              Some fxhash generators live entirely on-chain through onchfs. Resolve them with a
              browser service worker or your own HTTP endpoint, then render them on screen with the
              same <code>Artwork</code> component.
            </p>
            <p className="mt-4 max-w-md text-sm leading-6 text-faint">
              Choose the worker for browser-only apps, or the proxy when your app and server-side
              tools need ordinary HTTP responses.
            </p>
            <Link className="docs-text-link mt-6 inline-block" href="/guide/onchfs">
              Choose an onchfs resolver →
            </Link>
          </div>
        </div>
      </section>

      <section id="market" className="scroll-mt-16 border-t border-line">
        <div className="mx-auto max-w-[1200px] px-4 py-24 sm:px-6 lg:py-32">
          <div className="grid items-start gap-12 lg:grid-cols-[.95fr_1.05fr]">
            <div>
              <div className="section-kicker">Market data</div>
              <h2 className="mt-4 text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">
                Market history.
                <br />
                <span className="text-muted">Ready to render.</span>
              </h2>
              <p className="mt-5 max-w-md leading-7 text-muted">
                Backfill one project&rsquo;s listings, offers, sales and mints with the CLI, then
                render the result with <code>MarketStats</code>. Floor, median, volume buckets and
                the daily series follow fxhash&rsquo;s own stat definitions.
              </p>
              <p className="mt-4 max-w-md text-sm leading-6 text-faint">
                The artifact below is a static file this site hosts, indexed from TzKT. On Ethereum
                and Base only sales are recoverable, because listings there are signed off-chain.
              </p>
              <Link className="docs-text-link mt-6 inline-block" href="/guide/market">
                Index a project&rsquo;s market history &rarr;
              </Link>
              <CodeBlock
                className="mt-6"
                language="tsx"
                code={`const { index } = useMarketIndex("/market-index.json")

<MarketStats.Root index={index}>
  <MarketStats.Tiles />
  <MarketStats.FloorChart />
  <MarketStats.Events limit={6} />
</MarketStats.Root>`}
              />
            </div>
            <MarketDemo />
          </div>
        </div>
      </section>

      <section className="border-t border-line">
        <div className="mx-auto max-w-[1200px] px-4 py-24 sm:px-6 lg:py-28">
          <div className="section-kicker">Built on public data</div>
          <h2 className="mt-4 max-w-3xl text-3xl font-semibold tracking-[-0.045em] sm:text-5xl">
            See where your artwork comes from.
          </h2>
          <p className="mt-5 max-w-2xl leading-7 text-muted">
            Public records and artwork files come from the networks and storage systems where they
            live. Nothing is hidden behind a required backend: the services and contract addresses
            are visible, configurable, and easy to verify.
          </p>
          <div className="mt-10 border-t border-line">
            {(
              [
                [
                  "Projects and tokens",
                  "The two things you work with: a project and one edition.",
                  "/understand/data-model",
                ],
                [
                  "Where data comes from",
                  "See where each piece of information comes from.",
                  "/understand/sources",
                ],
                [
                  "How artwork URLs are built",
                  "How a stored artwork reference becomes a browser URL.",
                  "/understand/urls",
                ],
              ] as const
            ).map(([title, copy, href]) => (
              <Link
                key={href}
                href={href}
                className="group grid gap-2 border-b border-line py-6 transition-colors hover:text-primary sm:grid-cols-[.8fr_1.2fr_auto] sm:items-center sm:gap-8"
              >
                <h3 className="font-medium">{title}</h3>
                <p className="text-sm leading-6 text-muted">{copy}</p>
                <span className="text-sm text-faint transition-colors group-hover:text-primary">
                  Read →
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-line bg-surface">
        <div className="mx-auto grid max-w-[1200px] items-center gap-6 px-4 py-14 sm:px-6 md:grid-cols-[.9fr_1.1fr] md:gap-12 md:py-16">
          <div>
            <div className="section-kicker">LLM-ready</div>
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.04em] sm:text-3xl">
              Bring your own agents.
            </h2>
          </div>
          <div>
            <p className="max-w-xl text-sm leading-6 text-muted sm:text-base sm:leading-7">
              Point coding agents to one machine-readable map of the concepts, packages,
              documentation routes, and working examples.
            </p>
            <Link className="docs-text-link mt-4 inline-block" href="/llms">
              Read llms.txt →
            </Link>
          </div>
        </div>
      </section>

      <footer className="home-footer border-t border-line py-24 text-center sm:py-32">
        <div className="relative z-10 mx-auto max-w-[1200px] px-4 sm:px-6">
          <div className="section-kicker">Build from public data</div>
          <h2 className="mx-auto mt-4 max-w-4xl text-4xl font-semibold tracking-[-0.05em] sm:text-6xl">
            <span className="block">Own the path from</span>
            <span className="mt-2 flex flex-wrap items-center justify-center gap-x-[.18em]">
              <span>crypto</span>
              <span className="home-footer-mark" aria-hidden="true">
                <img src="/logo-original.png" alt="" />
              </span>
              <span>to canvas.</span>
            </span>
          </h2>
          <div className="mt-10">
            <Button render={<Link href="/guide/getting-started" />}>Start building</Button>
          </div>
        </div>
      </footer>
    </>
  )
}

function CapabilityShowcase() {
  const samples: CarouselSample[] = [
    {
      id: "contrapuntos",
      name: CONTRAPUNTOS_TOKEN.name ?? "contrapuntos",
      captureMode: "live",
      generatorStorage: "ipfs",
      token: CONTRAPUNTOS_TOKEN,
    },
    ...CURATED_PROJECT_EXAMPLES.map(example => ({
      id: example.slug,
      name: example.name,
      captureMode: example.captureMode,
      generatorStorage: example.generatorStorage,
      example,
    })),
  ]
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [motionDirection, setMotionDirection] = useState<-1 | 1>(1)
  const pointerStart = useRef<number | null>(null)
  const lastWheel = useRef(0)
  const total = samples.length
  const rotate = (step: number) => {
    setMotionDirection(step < 0 ? -1 : 1)
    setSelectedIndex(current => (current + step + total) % total)
  }

  return (
    <div className="gallery-shell py-24 lg:py-32">
      <header className="gallery-heading mx-auto max-w-[1200px] px-4 sm:px-6">
        <div>
          <div className="section-kicker">
            Fresh{" "}
            <img src="/logo-original.png" alt="whitehash" className="inline-block h-3 w-auto" />{" "}
            from the chain
          </div>
          <h2 className="gallery-tagline mt-5 max-w-5xl font-display font-semibold">
            One renderer.
            <br />
            <span className="text-muted">Every artwork.</span>
          </h2>
        </div>
        <p className="max-w-sm text-sm leading-6 text-muted sm:text-base sm:leading-7">
          Browse live fxhash projects, not screenshots. Render work from IPFS and on-chain storage
          with previews, animation, sound, and live rendering intact.
        </p>
      </header>

      <div
        className="carousel-viewport mt-10 lg:mt-14"
        tabIndex={0}
        aria-label="Circular artwork rendering samples. Use left and right arrow keys to rotate."
        onKeyDown={event => {
          if (event.key === "ArrowLeft") rotate(-1)
          if (event.key === "ArrowRight") rotate(1)
        }}
        onWheel={event => {
          if (Math.abs(event.deltaX) < 24 || Math.abs(event.deltaX) < Math.abs(event.deltaY)) return
          const now = Date.now()
          if (now - lastWheel.current < 450) return
          lastWheel.current = now
          rotate(event.deltaX > 0 ? 1 : -1)
        }}
        onPointerDown={event => {
          if (event.target instanceof Element && event.target.closest(".carousel-arrow")) return
          pointerStart.current = event.clientX
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerUp={event => {
          if (pointerStart.current === null) return
          const distance = event.clientX - pointerStart.current
          pointerStart.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
          if (Math.abs(distance) > 40) rotate(distance > 0 ? -1 : 1)
        }}
        onPointerCancel={event => {
          pointerStart.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        }}
        onDragStart={event => event.preventDefault()}
      >
        <div className="carousel-stage">
          {samples.map((sample, index) => {
            let offset = index - selectedIndex
            if (offset > total / 2) offset -= total
            if (offset < -total / 2) offset += total
            const distance = Math.abs(offset)
            const angle = offset * 0.44
            const x = Number((Math.sin(angle) * 58).toFixed(3))
            const z = Number(((Math.cos(angle) - 1) * 580).toFixed(3))
            const style = {
              "--carousel-x": `${x}vw`,
              "--carousel-z": `${z}px`,
              "--carousel-rotate": `${offset * -18}deg`,
              "--carousel-scale": String(Math.max(0.64, 1 - distance * 0.09)),
              "--carousel-opacity": String(distance <= 2 ? 1 : 0),
              "--carousel-blur": `${distance * 3.5}px`,
              "--carousel-brightness": String(
                distance === 0 ? 1 : distance === 1 ? 0.56 : distance === 2 ? 0.34 : 0.2,
              ),
              zIndex: total - distance,
            } as CSSProperties

            return (
              <CarouselArtwork
                key={sample.id}
                sample={sample}
                active={distance <= 2}
                focused={distance === 0}
                hidden={distance > 2}
                style={style}
                onSelect={() => {
                  if (offset === 0) return
                  setMotionDirection(offset < 0 ? -1 : 1)
                  setSelectedIndex(index)
                }}
              />
            )
          })}
        </div>
        <div className="carousel-controls mx-auto max-w-[1200px]">
          <Button
            key={`previous-${selectedIndex}`}
            type="button"
            variant="secondary"
            size="icon"
            className={`carousel-arrow carousel-arrow-previous ${motionDirection === -1 ? "carousel-arrow-reacting" : ""}`}
            aria-label="Previous artwork"
            onClick={() => rotate(-1)}
          >
            <span aria-hidden>←</span>
          </Button>
          <Button
            key={`next-${selectedIndex}`}
            type="button"
            variant="secondary"
            size="icon"
            className={`carousel-arrow carousel-arrow-next ${motionDirection === 1 ? "carousel-arrow-reacting" : ""}`}
            aria-label="Next artwork"
            onClick={() => rotate(1)}
          >
            <span aria-hidden>→</span>
          </Button>
        </div>
      </div>
      <div className="carousel-hint mx-auto max-w-[1200px] px-4 sm:px-6">
        <span className="hidden sm:inline">
          Swipe, use arrow keys, or click the arrows to browse
        </span>
        <span className="sm:hidden">Swipe to browse</span>
        <span aria-hidden>↔</span>
      </div>
    </div>
  )
}

function CarouselArtwork({
  sample,
  active,
  focused,
  hidden,
  style,
  onSelect,
}: {
  sample: CarouselSample
  active: boolean
  focused: boolean
  hidden: boolean
  style: CSSProperties
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      className={focused ? "carousel-item carousel-item-focused" : "carousel-item"}
      aria-label={`${sample.name}, ${sample.captureMode} rendering sample`}
      aria-current={focused ? "true" : undefined}
      aria-hidden={hidden}
      tabIndex={hidden ? -1 : 0}
      style={style}
      onClick={onSelect}
    >
      {active ? (
        sample.token ? (
          <StaticCarouselArtworkContent sample={sample} />
        ) : sample.example ? (
          <ProjectCarouselArtworkContent example={sample.example} />
        ) : null
      ) : (
        <>
          <div className="carousel-frame">
            <CarouselSkeleton />
          </div>
          <div className="carousel-caption">
            <span>{sample.name}</span>
          </div>
        </>
      )}
    </button>
  )
}

interface CarouselSample {
  id: string
  name: string
  captureMode: string
  generatorStorage: string
  token?: WhitehashToken
  example?: CuratedProjectExample
}

function showcaseChainLabel(chain: string) {
  if (chain === "tezos:mainnet") return "Tezos"
  if (chain === "eip155:1") return "Ethereum"
  if (chain === "eip155:8453") return "Base"
  return chain
}

function CarouselSkeleton() {
  return (
    <Skeleton
      className="carousel-artwork carousel-skeleton"
      role="status"
      aria-label="Loading artwork"
    />
  )
}

function StaticCarouselArtworkContent({
  sample,
}: {
  sample: CarouselSample & { token?: WhitehashToken }
}) {
  if (!sample.token) return null
  return (
    <>
      <div className="carousel-frame">
        <Artwork.Root token={sample.token} className="carousel-artwork">
          <Artwork.Image source="display" draggable={false} />
        </Artwork.Root>
      </div>
      <div className="carousel-caption">
        <span>{sample.name}</span>
        <span>{showcaseChainLabel(sample.token.chain)}</span>
      </div>
    </>
  )
}

function ProjectCarouselArtworkContent({ example }: { example: CuratedProjectExample }) {
  const { tokens } = useProject(example.ref)
  const [iterationIndex, setIterationIndex] = useState(0)

  useEffect(() => {
    if (tokens.length > 0) setIterationIndex(Math.floor(Math.random() * tokens.length))
  }, [tokens.length])

  const token = tokens[iterationIndex] ?? tokens[0] ?? null

  return (
    <>
      <div className="carousel-frame">
        {token ? (
          <Artwork.Root key={tokenKey(token)} token={token} className="carousel-artwork">
            <Artwork.Image source="display" draggable={false} />
          </Artwork.Root>
        ) : (
          <CarouselSkeleton />
        )}
      </div>
      <div className="carousel-caption">
        <span>{example.name}</span>
        <span>{showcaseChainLabel(example.ref.chain)}</span>
      </div>
    </>
  )
}

function ProjectRoute({ projectRef, onBack }: { projectRef: ProjectRef; onBack: () => void }) {
  const [token, setToken] = useState<WhitehashToken | null>(null)
  if (token) return <TokenExperience token={token} onBack={() => setToken(null)} />
  return <ProjectGallery project={projectRef} onOpenToken={setToken} onBack={onBack} />
}

function TokenRoute({
  tokenKeyWanted,
  tokens,
  loading,
  onBack,
}: {
  tokenKeyWanted: string
  tokens: WhitehashToken[]
  loading: boolean
  onBack: () => void
}) {
  const token = tokens.find(value => tokenKey(value) === tokenKeyWanted)
  if (!token)
    return (
      <DocsPage className="pt-8">
        <Button variant="link" onClick={onBack}>
          ← Back
        </Button>
        <p className="mt-3 text-muted">
          {loading ? "Loading…" : "Token not found in this wallet."}
        </p>
      </DocsPage>
    )
  return <TokenExperience token={token} onBack={onBack} />
}

function DirectTokenRoute({ tokenRef, onBack }: { tokenRef: TokenRef; onBack: () => void }) {
  const { client } = useWhitehash()
  const [token, setToken] = useState<WhitehashToken | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setToken(null)
    setError(null)
    void client
      .getToken(tokenRef)
      .then(value => {
        if (alive) setToken(value)
      })
      .catch(cause => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [client, tokenRef.chain, tokenRef.contract, tokenRef.tokenId])
  if (token) return <TokenExperience token={token} onBack={onBack} />
  return (
    <DocsPage className="pt-8">
      <Button variant="link" onClick={onBack}>
        ← Back
      </Button>
      <p className="mt-3 text-muted">{error ?? "Loading token…"}</p>
    </DocsPage>
  )
}

function TokenExperience({ token, onBack }: { token: WhitehashToken; onBack: () => void }) {
  const [tab, setTab] = useState<"details" | "explore">("details")
  return (
    <DocsPage className="pt-5">
      <Button variant="link" onClick={onBack}>
        ← Back
      </Button>
      <div className="mt-4 flex gap-2">
        <Button
          size="sm"
          variant={tab === "details" ? "primary" : "secondary"}
          onClick={() => setTab("details")}
        >
          Details
        </Button>
        <Button
          size="sm"
          variant={tab === "explore" ? "primary" : "secondary"}
          onClick={() => setTab("explore")}
        >
          Explore
        </Button>
      </div>
      {tab === "details" ? (
        <TokenDetails token={token} className="pt-0" />
      ) : (
        <Variations token={token} />
      )}
    </DocsPage>
  )
}
