import { createContext, useContext, type ReactNode } from 'react';

/** TanStack renders each column's cell function as a React component. Keep its identity while
 * readings change so the focused link or open menu survives each refresh. */
export function tableCells<Row, Values extends object>() {
  const Context = createContext<Values | null>(null);
  function cell(render: (item: Row, values: Values) => ReactNode) {
    return function Cell({ row }: { row: { original: Row } }) {
      const values = useContext(Context);
      if (!values) throw new Error('Missing table cell provider');
      return render(row.original, values);
    };
  }
  return { Provider: Context.Provider, cell };
}
