import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

interface GlideBox {
  offset: number
  size: number
  /** False for the first placement, so the thumb appears in place. */
  animate: boolean
}

/**
 * A highlight that slides to the selected item on the glide spring instead
 * of jumping. The container must be `position: relative`; the selected item
 * is found with `selector` (default `[aria-selected=true]`).
 *
 * The item is re-measured after every render and whenever the container or
 * one of its children resizes, so the highlight stays glued to the item when
 * its label changes width (e.g. switching the UI language) or a webfont loads
 * without a React render.
 */
export function useGlide<T extends HTMLElement>(
  dependency: unknown,
  { axis = 'y', selector = '[aria-selected="true"]' }: { axis?: 'x' | 'y'; selector?: string } = {}
) {
  const ref = useRef<T>(null)
  const [box, setBox] = useState<GlideBox | null>(null)
  const lastItem = useRef<HTMLElement | null>(null)
  const measureRef = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    measureRef.current = () => {
      const container = ref.current
      const item = container?.querySelector<HTMLElement>(selector)
      if (!container || !item) {
        lastItem.current = null
        setBox(null)
        return
      }
      const offset = axis === 'y' ? item.offsetTop : item.offsetLeft
      const size = axis === 'y' ? item.offsetHeight : item.offsetWidth
      // Only slide when the selected element itself changed. The same element
      // changing size (new label width, font swap) should snap into place.
      const itemChanged = lastItem.current !== item
      lastItem.current = item
      setBox((prev) => {
        if (prev && prev.offset === offset && prev.size === size) return prev
        return { offset, size, animate: prev !== null && itemChanged }
      })
    }
    measureRef.current()
  })

  useLayoutEffect(() => {
    const container = ref.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measureRef.current())
    observer.observe(container)
    for (const child of Array.from(container.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [dependency, axis, selector])

  const thumb: CSSProperties | undefined = box
    ? {
        ...(axis === 'y'
          ? { top: 0, height: box.size, translate: `0 ${box.offset}px` }
          : { left: 0, width: box.size, translate: `${box.offset}px 0` }),
        transition: box.animate
          ? `translate 300ms var(--ease-spring-glide), ${axis === 'y' ? 'height' : 'width'} 300ms var(--ease-spring-glide)`
          : 'none'
      }
    : undefined

  return { ref, thumb }
}
