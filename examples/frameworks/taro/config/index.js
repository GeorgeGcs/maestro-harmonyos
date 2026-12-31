const path = require('node:path')
const projectPath = process.env.MAESTRO_TARO_PROJECT
if (!projectPath || !path.isAbsolute(projectPath)) throw new Error('MAESTRO_TARO_PROJECT must be the full path of a disposable Stage project')

module.exports = {
  projectName: 'maestro-taro-counter',
  designWidth: 750,
  sourceRoot: 'src',
  outputRoot: 'dist',
  plugins: ['@tarojs/plugin-platform-harmony-cpp'],
  framework: 'react',
  compiler: 'vite',
  harmony: { compiler: 'vite', projectPath, hapName: 'entry' }
}
