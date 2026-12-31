<template>
  <view class="detail">
    <text id="detail.count">上页计数 {{ count }}</text>
    <input id="detail.code" v-model="code" placeholder="输入测试编号" maxlength="16" />
    <text id="detail.echo">{{ code ? '当前编号 ' + code : '未填写' }}</text>
    <button id="detail.back" @click="goBack">回到计数器</button>
  </view>
</template>

<script>
export default {
  data() { return { count: '', code: '' } },
  onLoad(query) { this.count = query.count },
  methods: {
    goBack() { uni.navigateBack() }
  }
}
</script>

<style>
.detail {
  padding: 24px;
}
input {
  margin: 16px 0;
  padding: 12px;
  border: 1px solid #70849c;
  border-radius: 8px;
}
button {
  margin-top: 16px;
}
</style>
