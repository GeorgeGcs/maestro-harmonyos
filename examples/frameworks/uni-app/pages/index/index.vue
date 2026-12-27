<template>
  <view class="counter">
    <text id="counter.value">{{ '计数 ' + count }}</text>
    <button id="counter.add" @click="increment">{{ english ? 'Add once' : '增加一次' }}</button>
    <button id="counter.language" @click="toggleCaption">切换文案</button>
    <button id="counter.toggle" @click="toggleReady">切换可用性</button>
    <button id="testButton" :disabled="!ready" @click="submit">提交</button>
    <button id="loadingExample" :loading="true" :disabled="true">加载示例</button>
    <button id="disabledExample" :disabled="true">禁用示例</button>
  </view>
</template>

<script>
export default {
  data() {
    return { count: 0, ready: true, english: false }
  },
  methods: {
    increment() { this.count += 1 },
    toggleCaption() { this.english = !this.english },
    toggleReady() { this.ready = !this.ready },
    submit() {
      if (this.ready) this.increment()
    }
  }
}
</script>

<style>
.counter {
  padding: 24px;
}
</style>
