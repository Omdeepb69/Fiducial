declare module 'clipper-lib' {
  interface IntPoint { X: number; Y: number }
  const lib: { [name: string]: never } & Record<string, any>
  export default lib
  export type { IntPoint }
}
