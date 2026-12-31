// @vitest-environment happy-dom
import { act, useState, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Dialog } from "../src/components/dialog.js"
import { Field } from "../src/components/field.js"
import { ToggleGroup } from "../src/components/toggle-group.js"
import { Tooltip } from "../src/components/tooltip.js"

let container: HTMLElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = (node: ReactNode) => act(async () => root.render(node))
const press = (key: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    )
  })

describe("Field", () => {
  it("links the label to the control and forwards an input ref", async () => {
    let control: HTMLInputElement | null = null
    await render(
      <Field.Root>
        <Field.Label>Wallet</Field.Label>
        <Field.Control
          defaultValue="tz1"
          ref={element => {
            // Fails to compile if the ref is no longer typed as an input.
            element?.select()
            control = element
          }}
        />
      </Field.Root>,
    )
    const input = container.querySelector("input")
    expect(control).toBe(input)
    expect(input?.id).toBeTruthy()
    expect(container.querySelector("label")?.htmlFor).toBe(input?.id)
  })
})

function Example() {
  const [value, setValue] = useState("a")
  return (
    <ToggleGroup value={value} onValueChange={setValue}>
      <ToggleGroup.Item value="a">A</ToggleGroup.Item>
      <ToggleGroup.Item value="b">B</ToggleGroup.Item>
      <ToggleGroup.Item value="c">C</ToggleGroup.Item>
    </ToggleGroup>
  )
}

describe("ToggleGroup", () => {
  const pressed = () =>
    [...container.querySelectorAll("[data-pressed]")].map(item => item.textContent)

  it("selects one item and refuses to deselect it", async () => {
    await render(<Example />)
    const items = container.querySelectorAll("button")
    expect(pressed()).toEqual(["A"])
    await act(async () => items[1]?.click())
    expect(pressed()).toEqual(["B"])
    await act(async () => items[1]?.click())
    expect(pressed()).toEqual(["B"])
  })

  it("moves focus with the horizontal arrows, Home, and End", async () => {
    await render(<Example />)
    await act(async () => container.querySelector("button")?.focus())
    const visited: (string | null | undefined)[] = []
    for (const key of ["ArrowRight", "End", "Home", "ArrowDown"]) {
      await press(key)
      visited.push(document.activeElement?.textContent)
    }
    expect(visited).toEqual(["B", "C", "A", "A"])
  })
})

describe("Dialog", () => {
  it("opens from its trigger, names itself, and closes on Escape", async () => {
    await render(
      <Dialog>
        <Dialog.Trigger>Open</Dialog.Trigger>
        <Dialog.Content>
          <Dialog.Title>Details</Dialog.Title>
        </Dialog.Content>
      </Dialog>,
    )
    const dialog = () => document.querySelector('[role="dialog"]')
    expect(dialog()).toBeNull()
    await act(async () => container.querySelector("button")?.click())
    const label = dialog()?.getAttribute("aria-labelledby")
    expect(document.getElementById(label ?? "")?.textContent).toBe("Details")
    await press("Escape")
    expect(dialog()).toBeNull()
  })
})

describe("Controlled Dialog", () => {
  it("reports dismissal and stays open until the owner closes it", async () => {
    const changes: boolean[] = []
    await render(
      <Dialog open onOpenChange={open => changes.push(open)}>
        <Dialog.Content>
          <Dialog.Title>Details</Dialog.Title>
        </Dialog.Content>
      </Dialog>,
    )
    await press("Escape")
    expect(changes).toEqual([false])
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })
})

describe("Tooltip", () => {
  it("opens when its trigger receives keyboard focus", async () => {
    await render(
      <Tooltip>
        <Tooltip.Trigger>Info</Tooltip.Trigger>
        <Tooltip.Content>Stored on chain</Tooltip.Content>
      </Tooltip>,
    )
    expect(document.body.textContent).not.toContain("Stored on chain")
    await press("Tab")
    await act(async () => container.querySelector("button")?.focus())
    expect(document.body.textContent).toContain("Stored on chain")
  })
})
