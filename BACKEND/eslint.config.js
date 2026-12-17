import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'web/**/*', 'src/**/*', 'server.ts', 'gas/**/*', 'gas-auth-poc/**/*']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
