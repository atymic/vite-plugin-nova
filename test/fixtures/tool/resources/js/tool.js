import Tool from './components/Tool'

if (process.env.NODE_ENV !== 'production') {
  console.log('development build')
}

Nova.booting((app) => {
  app.component('fixture-tool', Tool)
})
