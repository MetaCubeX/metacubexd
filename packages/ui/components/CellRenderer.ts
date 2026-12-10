import type { FunctionalComponent, VNode } from 'vue'

/**
 * Render a cell's VNode through a component with a stable identity so Vue
 * patches cells in place on high-frequency updates instead of unmounting and
 * remounting every cell.
 */
export const CellRenderer: FunctionalComponent<{
  render: () => VNode | string | null
}> = (props) => props.render() as VNode

CellRenderer.props = ['render']
