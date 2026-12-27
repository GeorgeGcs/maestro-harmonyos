import React, {useState} from 'react';
import {Pressable, ScrollView, Text, View} from 'react-native';

export default function App() {
  const [count, setCount] = useState(0);
  const [english, setEnglish] = useState(false);
  const [reversed, setReversed] = useState(false);
  const [last, setLast] = useState('无');
  const add = () => setCount(value => value + 1);
  const rows = reversed ? ['B', 'A'] : ['A', 'B'];
  return (
    <ScrollView contentContainerStyle={{paddingHorizontal: 20, paddingVertical: 40}}>
      <Text testID="counter.value">{'计数 ' + count}</Text>
      <Pressable testID="counter.add" nativeID="counter.nativeFallback"
        accessibilityRole="button" onPress={add} style={{padding: 12}}>
        <Text>{english ? 'Add once' : '增加一次'}</Text>
      </Pressable>
      <Pressable nativeID="counter.language" onPress={() => setEnglish(!english)}
        style={{padding: 12}}>
        <Text>切换文案</Text>
      </Pressable>
      <Pressable onPress={() => setReversed(!reversed)} style={{padding: 12}}>
        <Text>交换顺序</Text>
      </Pressable>
      <View style={{flexDirection: 'row'}}>
        {rows.map(key => (
          <Pressable key={(reversed ? 'new-' : 'old-') + key} testID={'row.' + key}
            onPress={() => setLast(key)} style={{padding: 14}}>
            <Text>选择</Text>
          </Pressable>
        ))}
      </View>
      <Text testID="rows.last">{'已选 ' + last}</Text>
      <Pressable accessibilityLabel="语义计数" accessibilityRole="button"
        style={{width: 44, height: 44, marginVertical: 8, backgroundColor: '#205493', borderRadius: 22}}
        onPress={add}>
        <View style={{width: 22, height: 2, top: 21, left: 11, backgroundColor: 'white'}} />
        <View style={{width: 2, height: 22, top: 9, left: 21, backgroundColor: 'white'}} />
      </Pressable>
      <View accessible accessibilityLabel="操作说明">
        <Text>每次点击</Text>
        <Text>只增加一次</Text>
      </View>
    </ScrollView>
  );
}
