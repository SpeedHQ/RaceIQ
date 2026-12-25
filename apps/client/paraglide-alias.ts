/** Points the translation imports of `@raceiq/client-platform` at one generated output directory. */
export const paraglideAlias = (directory: string) => ({
  find: /^@raceiq\/client-platform\/(messages|runtime)$/,
  replacement: `${directory.replaceAll("\\", "/")}/$1.js`,
});
