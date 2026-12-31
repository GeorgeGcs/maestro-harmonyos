import React, { useState } from 'react'
import { Button, View, Text } from '@tarojs/components'

export default function Counter() {
  const [count, setCount] = useState(0)
  const [english, setEnglish] = useState(false)
  return (
    <View style={{ padding: '36px', marginTop: '80px' }}>
      <Text id='counter.value' style={{ fontSize: '32px' }}>{'计数 ' + count}</Text>
      <Button id='counter.add' onClick={() => setCount(v => v + 1)}>{english ? 'Add once' : '增加一次'}</Button>
      <Button id='counter.language' onClick={() => setEnglish(v => !v)}>切换文案</Button>
    </View>
  )
}
